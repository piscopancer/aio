use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::time::Duration;

use notify::event::ModifyKind;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use crate::application::library::LibraryService;
use crate::domain::library::{FolderPath, LibraryFolders};

/// Gives bursts of copy and rename events time to settle before the index reads the files.
const QUIET_PERIOD: Duration = Duration::from_millis(750);

enum Request {
  FoldersChanged,
  Focused,
  FilesChanged(notify::Result<Event>),
  Stop,
}

/// Keeps filesystem notifications and the scans they trigger off the window thread.
pub struct FolderMonitor(Sender<Request>);

impl FolderMonitor {
  pub fn start(library: Arc<LibraryService>) -> Self {
    let (requests, inbox) = mpsc::channel();
    let worker = MonitorWorker {
      library,
      requests: requests.clone(),
      watcher: None,
      roots: LibraryFolders::default(),
      watches: HashMap::new(),
      pending: HashSet::new(),
    };
    std::thread::spawn(move || worker.run(inbox));
    Self(requests)
  }

  pub fn folders_changed(&self) {
    let _ = self.0.send(Request::FoldersChanged);
  }

  pub fn focused(&self) {
    let _ = self.0.send(Request::Focused);
  }
}

impl Drop for FolderMonitor {
  fn drop(&mut self) {
    let _ = self.0.send(Request::Stop);
  }
}

struct MonitorWorker {
  library: Arc<LibraryService>,
  requests: Sender<Request>,
  watcher: Option<RecommendedWatcher>,
  roots: LibraryFolders,
  /// Each registered path and whether its native watch is active.
  watches: HashMap<PathBuf, bool>,
  pending: HashSet<PathBuf>,
}

impl MonitorWorker {
  fn run(mut self, inbox: Receiver<Request>) {
    self.sync_watches(false);
    // Watch before scanning so events during the initial scan are picked up afterwards.
    if let Err(error) = self.library.scan() {
      eprintln!("startup scan failed: {error}");
    }
    self.pending.clear();
    loop {
      let request = if self.pending.is_empty() {
        inbox.recv().map_err(|_| RecvTimeoutError::Disconnected)
      } else {
        inbox.recv_timeout(QUIET_PERIOD)
      };
      match request {
        Ok(Request::FoldersChanged) => self.sync_watches(false),
        Ok(Request::Focused) => self.sync_watches(true),
        Ok(Request::FilesChanged(Ok(event))) => self.files_changed(event),
        Ok(Request::FilesChanged(Err(error))) => self.watch_failed(error),
        Ok(Request::Stop) | Err(RecvTimeoutError::Disconnected) => break,
        Err(RecvTimeoutError::Timeout) => {
          if let Err(error) = self.library.refresh_folders(&std::mem::take(&mut self.pending)) {
            eprintln!("refreshing changed library folders failed: {error}");
          }
        }
      }
    }
  }

  fn sync_watches(&mut self, focused: bool) {
    match self.library.registered_folders() {
      Ok(roots) => self.roots = roots,
      Err(error) => {
        eprintln!("reading folders for library monitoring failed: {error}");
        return;
      }
    }
    let watcher = &mut self.watcher;
    self.watches.retain(|path, active| {
      if !self.roots.folders().iter().any(|folder| folder.as_path() == path) {
        if *active && let Some(watcher) = watcher {
          let _ = watcher.unwatch(path);
        }
        return false;
      }
      if focused && *active && !path.is_dir() {
        if let Some(watcher) = watcher {
          let _ = watcher.unwatch(path);
        }
        *active = false;
      }
      true
    });
    if self.watcher.is_none() && (focused || self.watches.is_empty()) {
      let requests = self.requests.clone();
      self.watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        if !matches!(&event, Ok(event) if event.kind.is_access() && !event.need_rescan()) {
          let _ = requests.send(Request::FilesChanged(event));
        }
      })
      .inspect_err(|error| eprintln!("starting library folder monitoring failed: {error}"))
      .ok();
    }
    for folder in self.roots.folders() {
      let path = folder.as_path();
      let active = self.watches.get(path).copied();
      if active == Some(true) || (active == Some(false) && !focused) {
        continue;
      }
      if let Some(watcher) = &mut self.watcher {
        let result = watcher.watch(path, RecursiveMode::Recursive);
        if active.is_none()
          && let Err(error) = &result
        {
          eprintln!("watching {} failed: {error}", path.display());
        }
        self.watches.insert(path.to_path_buf(), result.is_ok());
      } else {
        self.watches.insert(path.to_path_buf(), false);
      }
      self.pending.insert(path.to_path_buf());
    }
  }

  fn files_changed(&mut self, event: Event) {
    if event.need_rescan() && event.paths.is_empty() {
      self.pending.extend(self.watches.keys().cloned());
    }
    for path in event.paths {
      let Ok(path) = FolderPath::new(path) else { continue };
      if let Some(root) = self.roots.containing(&path) {
        let root_path = root.as_path().to_path_buf();
        if root == &path
          && matches!(
            event.kind,
            EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
          )
        {
          self.stop_watching(&root_path);
        }
        self.pending.insert(root_path);
      }
    }
  }

  fn watch_failed(&mut self, error: notify::Error) {
    eprintln!("library folder monitoring failed: {error}");
    let affected: HashSet<_> = error
      .paths
      .iter()
      .filter_map(|path| FolderPath::new(path).ok())
      .filter_map(|path| {
        self
          .roots
          .containing(&path)
          .map(|folder| folder.as_path().to_path_buf())
      })
      .collect();
    if error.paths.is_empty() {
      self.watcher = None;
      self.watches.values_mut().for_each(|active| *active = false);
      self.pending.extend(self.watches.keys().cloned());
    }
    for path in affected {
      self.stop_watching(&path);
      self.pending.insert(path);
    }
  }

  fn stop_watching(&mut self, path: &Path) {
    if let Some(watcher) = &mut self.watcher {
      let _ = watcher.unwatch(path);
    }
    self.watches.insert(path.to_path_buf(), false);
  }
}
