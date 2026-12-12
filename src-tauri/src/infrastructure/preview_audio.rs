use std::collections::VecDeque;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::Duration;

use crate::application::ports::{FetchJob, FetchProgress};

const MAX_ENTRIES: usize = 8;
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
const READ_BYTES: u64 = 256 * 1024;

#[derive(Default)]
pub struct PreviewAudioCache {
  entries: Mutex<VecDeque<(String, Arc<Entry>)>>,
}

struct Entry {
  token: String,
  transfer: OnceLock<io::Result<Arc<Transfer>>>,
}

struct Transfer {
  len: u64,
  state: Mutex<TransferState>,
  changed: Condvar,
}

struct TransferState {
  file: File,
  received: u64,
  failed: bool,
}

pub enum PreviewBytes {
  Missing,
  Unsatisfiable {
    len: u64,
  },
  Head {
    len: u64,
  },
  Data {
    len: u64,
    start: u64,
    data: Vec<u8>,
    partial: bool,
  },
}

impl PreviewAudioCache {
  fn find(&self, matches: impl Fn(&str, &Entry) -> bool) -> Option<Arc<Entry>> {
    let mut entries = self.entries.lock().unwrap();
    let index = entries.iter().position(|(key, entry)| matches(key, entry))?;
    let pair = entries.remove(index)?;
    let entry = pair.1.clone();
    entries.push_back(pair);
    Some(entry)
  }

  pub fn open<R: Read + Send + 'static>(
    &self,
    key: &str,
    open_body: impl FnOnce() -> io::Result<(u64, R)>,
  ) -> Option<String> {
    let entry = {
      let mut entries = self.entries.lock().unwrap();
      let pair = if let Some(index) = entries.iter().position(|(stored, _)| stored == key) {
        entries.remove(index)?
      } else {
        if entries.len() == MAX_ENTRIES {
          let index = entries.iter().position(|(_, entry)| Arc::strong_count(entry) == 1)?;
          entries.remove(index);
        }
        let token = format!("{:032x}", rand::random::<u128>());
        (
          key.to_owned(),
          Arc::new(Entry {
            token,
            transfer: OnceLock::new(),
          }),
        )
      };
      let entry = pair.1.clone();
      entries.push_back(pair);
      entry
    };
    let transfer = entry.transfer.get_or_init(|| {
      let (len, body) = open_body()?;
      if !(1..=MAX_FILE_BYTES).contains(&len) {
        return Err(io::Error::other("audio size is outside the preview cache limit"));
      }
      let transfer = Arc::new(Transfer {
        len,
        state: Mutex::new(TransferState {
          file: tempfile::tempfile()?,
          received: 0,
          failed: false,
        }),
        changed: Condvar::new(),
      });
      let receiver = transfer.clone();
      let active_entry = entry.clone();
      std::thread::Builder::new().spawn(move || {
        receiver.receive(body);
        drop(active_entry);
      })?;
      Ok(transfer)
    });
    if transfer
      .as_ref()
      .is_ok_and(|transfer| !transfer.state.lock().unwrap().failed)
    {
      return Some(entry.token.clone());
    }
    self
      .entries
      .lock()
      .unwrap()
      .retain(|(_, cached)| !Arc::ptr_eq(cached, &entry));
    None
  }

  pub fn save(&self, key: &str, job: &FetchJob<'_>, progress: &mut dyn FnMut(FetchProgress)) -> io::Result<bool> {
    let Some(entry) = self.find(|stored, _| stored == key) else {
      return Ok(false);
    };
    let Ok(transfer) = entry.transfer.wait() else {
      return Ok(false);
    };
    transfer.save(job, progress)
  }

  pub fn read(&self, token: &str, range: Option<&str>, head: bool) -> io::Result<PreviewBytes> {
    let Some(entry) = self.find(|_, entry| entry.token == token) else {
      return Ok(PreviewBytes::Missing);
    };
    let Ok(transfer) = entry.transfer.wait() else {
      return Ok(PreviewBytes::Missing);
    };
    if head {
      return Ok(PreviewBytes::Head { len: transfer.len });
    }
    transfer.read(range)
  }
}

impl Transfer {
  fn receive(&self, mut body: impl Read) {
    let mut buffer = vec![0; READ_BYTES as usize];
    loop {
      let count = body.read(&mut buffer);
      let mut state = self.state.lock().unwrap();
      let received = state.received;
      match count {
        Ok(count) if count > 0 && received + count as u64 <= self.len => {
          let written = state
            .file
            .seek(SeekFrom::Start(received))
            .and_then(|_| state.file.write_all(&buffer[..count]));
          if written.is_ok() {
            state.received += count as u64;
            self.changed.notify_all();
            if state.received == self.len {
              return;
            }
            continue;
          }
        }
        _ => {}
      }
      state.failed = true;
      self.changed.notify_all();
      return;
    }
  }

  fn read(&self, range: Option<&str>) -> io::Result<PreviewBytes> {
    let (start, end) = match range {
      Some(value) => match byte_range(value, self.len) {
        Some((start, end)) => (start, end.min(start + READ_BYTES)),
        None => return Ok(PreviewBytes::Unsatisfiable { len: self.len }),
      },
      None => (0, self.len),
    };
    let needed = if range.is_some() {
      (start + 64 * 1024).min(end)
    } else {
      end
    };
    let mut state = self.state.lock().unwrap();
    state = self
      .changed
      .wait_while(state, |state| state.received < needed && !state.failed)
      .unwrap();
    if state.failed {
      return Err(io::Error::other("preview audio transfer failed"));
    }
    let mut data = vec![0; (end.min(state.received) - start) as usize];
    state.file.seek(SeekFrom::Start(start))?;
    state.file.read_exact(&mut data)?;
    Ok(PreviewBytes::Data {
      len: self.len,
      start,
      data,
      partial: range.is_some(),
    })
  }

  fn save(&self, job: &FetchJob<'_>, progress: &mut dyn FnMut(FetchProgress)) -> io::Result<bool> {
    loop {
      let state = self.state.lock().unwrap();
      if job.cancelled.load(Ordering::Relaxed) {
        return Err(io::Error::other("the download was cancelled"));
      }
      if state.failed {
        return Ok(false);
      }
      let received = state.received;
      if received == self.len {
        break;
      }
      drop(state);
      progress(FetchProgress::Downloading {
        fraction: received as f32 / self.len as f32,
        total_bytes: self.len as u32,
      });
      let state = self.state.lock().unwrap();
      drop(
        self
          .changed
          .wait_timeout_while(state, Duration::from_millis(200), |state| {
            state.received == received && !state.failed
          })
          .unwrap(),
      );
    }

    let folder = job
      .target
      .parent()
      .ok_or_else(|| io::Error::other("missing download folder"))?;
    let mut output = tempfile::NamedTempFile::new_in(folder)?;
    {
      let mut state = self.state.lock().unwrap();
      state.file.rewind()?;
      io::copy(&mut state.file, &mut output)?;
    }
    if job.cancelled.load(Ordering::Relaxed) {
      return Err(io::Error::other("the download was cancelled"));
    }
    output.persist_noclobber(job.target).map_err(|error| error.error)?;
    Ok(true)
  }
}

/// A single HTTP byte range as a half-open interval within the file.
fn byte_range(value: &str, len: u64) -> Option<(u64, u64)> {
  let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
  if start.is_empty() {
    let suffix: u64 = end.parse().ok()?;
    return (suffix > 0).then_some((len.saturating_sub(suffix), len));
  }
  let start: u64 = start.parse().ok()?;
  let end = if end.is_empty() {
    len
  } else {
    end.parse::<u64>().ok()?.saturating_add(1).min(len)
  };
  (start < end).then_some((start, end))
}
