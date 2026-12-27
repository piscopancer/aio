use std::collections::VecDeque;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};

use crate::application::ports::FetchJob;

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
  paused: bool,
  listeners: usize,
  running: bool,
  complete: bool,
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

#[derive(Clone)]
pub struct StreamReader {
  seeking: Arc<AtomicBool>,
  transfer: Arc<Transfer>,
  position: u64,
}

impl StreamReader {
  pub fn interrupt_for_seek(&self) {
    // Synchronize with wait_while so the decoder cannot miss the wake-up.
    let _state = self.transfer.state.lock().unwrap();
    self.seeking.store(true, Ordering::Release);
    self.transfer.changed.notify_all();
  }

  pub fn seeking(&self) -> bool { self.seeking.load(Ordering::Acquire) }

  pub fn resume_reading(&self) { self.seeking.store(false, Ordering::Release); }

  pub fn len(&self) -> u64 { self.transfer.len }

  pub fn complete(&self) -> bool { self.transfer.state.lock().unwrap().complete }
}

impl Read for StreamReader {
  fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
    if buf.is_empty() || (self.len() > 0 && self.position >= self.len()) { return Ok(0); }
    let state = self.transfer.state.lock().unwrap();
    let mut state = self.transfer.changed.wait_while(state, |s| {
      s.received <= self.position && !s.failed && !s.paused && !s.complete && !self.seeking()
    }).unwrap();
    if state.complete && self.position >= state.received { return Ok(0); }
    if state.received <= self.position { return Err(io::Error::other("stream interrupted")); }
    state.file.seek(SeekFrom::Start(self.position))?;
    let count = state.file.read(buf)?;
    self.position += count as u64;
    Ok(count)
  }
}

impl Seek for StreamReader {
  fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
    let next = match pos {
      SeekFrom::Start(value) => Some(value),
      SeekFrom::Current(delta) => self.position.checked_add_signed(delta),
      SeekFrom::End(_) if self.len() == 0 => return Err(io::ErrorKind::Unsupported.into()),
      SeekFrom::End(delta) => self.len().checked_add_signed(delta),
    };
    self.position = next.ok_or(io::ErrorKind::InvalidInput)?;
    Ok(self.position)
  }
}

impl PreviewAudioCache {
  fn reader(&self, token: &str) -> Option<StreamReader> {
    let entry = self.find(|_, e| e.token == token)?;
    Some(StreamReader {
      transfer: entry.transfer.get()?.as_ref().ok()?.clone(),
      position: 0,
      seeking: Arc::default(),
    })
  }

  pub fn listen(&self, token: &str) -> Option<StreamReader> {
    let reader = self.reader(token)?;
    reader.transfer.state.lock().unwrap().listeners += 1;
    Some(reader)
  }

  pub fn discard(&self, token: &str) {
    self.entries.lock().unwrap().retain(|(_, entry)| entry.token != token);
  }

  pub fn failed(&self, token: &str) -> bool {
    self.reader(token).is_some_and(|reader| reader.transfer.state.lock().unwrap().failed)
  }

  pub fn pause(&self, token: &str) {
    if let Some(reader) = self.reader(token) {
      let mut state = reader.transfer.state.lock().unwrap();
      state.listeners = state.listeners.saturating_sub(1);
      if state.listeners != 0 { return; }
      state.paused = true;
      reader.transfer.changed.notify_all();
    }
  }

  pub fn complete(&self, key: &str) -> bool {
    self.find(|stored, _| stored == key).is_some_and(|entry| {
      let Some(Ok(transfer)) = entry.transfer.get() else { return false };
      let state = transfer.state.lock().unwrap();
      !state.failed && state.complete
    })
  }

  pub fn copy_complete(&self, key: &str, output: &mut impl Write) -> io::Result<bool> {
    let Some(entry) = self.find(|stored, _| stored == key) else { return Ok(false) };
    let Some(Ok(transfer)) = entry.transfer.get() else { return Ok(false) };
    let mut state = transfer.state.lock().unwrap();
    if state.failed || !state.complete { return Ok(false); }
    state.file.rewind()?;
    io::copy(&mut state.file, output)?;
    Ok(true)
  }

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
    open_body: impl Fn(u64) -> io::Result<(u64, R)>,
  ) -> Option<String> {
    let entry = {
      let mut entries = self.entries.lock().unwrap();
      let pair = if let Some(index) = entries.iter().position(|(stored, _)| stored == key) {
        entries.remove(index)?
      } else {
        if entries.len() == MAX_ENTRIES {
          let index = entries.iter().position(|(_, entry)| {
            Arc::strong_count(entry) == 1
              && entry.transfer.get().is_none_or(|t| t.as_ref().map_or(true, |t| Arc::strong_count(t) == 1))
          })?;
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
      let (len, body) = open_body(0)?;
      if len > MAX_FILE_BYTES {
        return Err(io::Error::other("audio size is outside the preview cache limit"));
      }
      let transfer = Arc::new(Transfer {
        len,
        state: Mutex::new(TransferState {
          file: tempfile::tempfile()?,
          received: 0,
          failed: false,
          paused: false,
          listeners: 0,
          running: true,
          complete: false,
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
    if let Ok(transfer) = transfer {
      let mut state = transfer.state.lock().unwrap();
      state.paused = false;
      if !state.failed {
        if !state.running && !state.complete {
          state.running = true;
          let offset = state.received;
          drop(state);
          let receiver = transfer.clone();
          match open_body(offset) {
            Ok((len, body)) if len == transfer.len || transfer.len == 0 => {
              std::thread::spawn(move || receiver.receive(body));
            }
            _ => {
              transfer.state.lock().unwrap().failed = true;
              transfer.changed.notify_all();
              self.discard(&entry.token);
              return None;
            }
          }
        }
        return Some(entry.token.clone());
      }
    }
    self.discard(&entry.token);
    None
  }

  pub fn save(&self, key: &str, job: &FetchJob<'_>) -> io::Result<bool> {
    let folder = job.target.parent().ok_or_else(|| io::Error::other("missing download folder"))?;
    let mut output = tempfile::NamedTempFile::new_in(folder)?;
    if !self.copy_complete(key, &mut output)? { return Ok(false); }
    if job.cancelled.load(Ordering::Relaxed) {
      return Err(io::Error::other("the download was cancelled"));
    }
    output.persist_noclobber(job.target).map_err(|error| error.error)?;
    Ok(true)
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
      if state.paused {
        state.running = false;
        self.changed.notify_all();
        return;
      }
      let received = state.received;
      match count {
        Ok(0) if self.len == 0 && received > 0 => {
          state.complete = true;
          self.changed.notify_all();
          return;
        }
        Ok(count) if count > 0 && received + count as u64 <= (if self.len == 0 { MAX_FILE_BYTES } else { self.len }) => {
          let written = state
            .file
            .seek(SeekFrom::Start(received))
            .and_then(|_| state.file.write_all(&buffer[..count]));
          if written.is_ok() {
            state.received += count as u64;
            self.changed.notify_all();
            if state.received == self.len {
              state.complete = true;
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
      .wait_while(state, |state| state.received < needed && !state.failed && !state.paused)
      .unwrap();
    if state.failed || state.received < needed {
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
