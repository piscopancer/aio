use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use super::error::{AppError, AppResult};
use super::ports::{AudioFiles, FolderRepository, Notifier, TrackIndex};
use super::views::{Folder, FolderCheck, ImportCandidate, Track};
use crate::domain::ids::{ArtistId, TrackId};
use crate::domain::library::{FolderPath, LibraryError, LibraryFolders};

/// Files written per transaction, which also sets how often scan progress is reported.
const BATCH: usize = 50;

/// Library folder management and the scan that keeps the track index in sync with the disk.
pub struct LibraryService {
  folders: Arc<dyn FolderRepository>,
  index: Arc<dyn TrackIndex>,
  files: Arc<dyn AudioFiles>,
  notifier: Arc<dyn Notifier>,
  /// The system music folder, which the library always reads; none when the system names none.
  system: Option<FolderPath>,
  scanning: AtomicBool,
  rescan: AtomicBool,
  scanning_files: Mutex<()>,
}

impl LibraryService {
  pub fn read_file_creation_times(&self, tracks: &mut [Track]) {
    for track in tracks {
      track.file_created_at = self.files.creation_time(Path::new(&track.path));
    }
  }

  pub fn available_track_files(&self, paths: impl IntoIterator<Item = String>) -> Vec<PathBuf> {
    paths
      .into_iter()
      .map(PathBuf::from)
      .filter(|path| self.files.file(path).is_some())
      .collect()
  }

  pub fn set_artist_cover(&self, artist: ArtistId, cover: Option<&str>) -> AppResult<()> {
    self.index.set_artist_cover(artist, cover)?;
    self.notifier.library_changed();
    Ok(())
  }

  pub fn new(
    folders: Arc<dyn FolderRepository>,
    index: Arc<dyn TrackIndex>,
    files: Arc<dyn AudioFiles>,
    notifier: Arc<dyn Notifier>,
    system: Option<FolderPath>,
  ) -> Self {
    Self {
      folders,
      index,
      files,
      notifier,
      system,
      scanning: AtomicBool::new(false),
      rescan: AtomicBool::new(false),
      scanning_files: Mutex::new(()),
    }
  }

  /// The library's folders, with the system music folder kept in them.
  fn library(&self) -> AppResult<LibraryFolders> {
    let mut library = self.folders.load_folders()?;
    if let Some(system) = &self.system {
      library.keep_system(system.clone());
    }
    Ok(library)
  }

  /// Adds the system music folder, taking in the folders inside it, unless a folder of the library already holds it; true when it was added, so a scan should read it.
  pub fn keep_system_folder(&self) -> AppResult<bool> {
    let Some(system) = &self.system else {
      return Ok(false);
    };
    let mut library = self.folders.load_folders()?;
    let added = library.keep_system(system.clone());
    if added {
      self.folders.save_folders(&library)?;
    }
    Ok(added)
  }

  /// Marks the system music folder among `folders` and puts it first, the rest keeping their order.
  pub fn mark_system(&self, mut folders: Vec<Folder>) -> Vec<Folder> {
    for folder in &mut folders {
      folder.system = FolderPath::new(&folder.path).is_ok_and(|path| self.system.as_ref() == Some(&path));
    }
    folders.sort_by_key(|folder| !folder.system);
    folders
  }

  pub fn add_folder(&self, path: &str) -> AppResult<()> {
    let folder = FolderPath::new(path)?;
    let mut library = self.library()?;
    library.add(folder)?;
    self.folders.save_folders(&library)
  }

  /// Removes a folder other than the system one; the system folder comes back, and is scanned, when the removed folder held it.
  pub fn remove_folder(&self, path: &str) -> AppResult<()> {
    let folder = FolderPath::new(path)?;
    let mut library = self.library()?;
    let system_back = library.remove(&folder)?;
    self.folders.save_folders(&library)?;
    self.notifier.library_changed();
    if system_back {
      self.scan()?;
    }
    Ok(())
  }

  /// Hides a folder's songs from the library, or shows them again; they stay indexed meanwhile.
  pub fn set_folder_hidden(&self, path: &str, hidden: bool) -> AppResult<()> {
    self.folders.set_folder_hidden(&FolderPath::new(path)?, hidden)?;
    self.notifier.library_changed();
    Ok(())
  }

  /// Tells whether files saved into `path` would show up in the library, and whether the folder can be added.
  pub fn check_folder(&self, path: &Path) -> AppResult<FolderCheck> {
    let folder = FolderPath::new(path)?;
    let mut library = self.library()?;
    let shown = folder.display();
    if let Some(holder) = library.containing(&folder) {
      return Ok(FolderCheck::InLibrary {
        path: shown,
        library: holder.display(),
      });
    }
    Ok(match library.add(folder) {
      Ok(()) => FolderCheck::WillBeAdded { path: shown },
      Err(LibraryError::Overlaps { existing }) => FolderCheck::Overlaps { path: shown, existing },
      Err(error) => return Err(error.into()),
    })
  }

  /// The library folder that holds `path`, adding `path` as a new library folder (and scanning it) when none does.
  pub fn ensure_folder(&self, path: &Path) -> AppResult<FolderPath> {
    let folder = FolderPath::new(path)?;
    let mut library = self.library()?;
    if let Some(holder) = library.containing(&folder) {
      return Ok(holder.clone());
    }
    library.add(folder.clone())?;
    self.folders.save_folders(&library)?;
    self.scan()?;
    Ok(folder)
  }

  pub fn import_candidate(&self, source: &str) -> AppResult<ImportCandidate> {
    self.files.import_candidate(Path::new(source))
  }

  pub fn import_song(&self, folder: &str, source: &str, allow_copy: bool) -> AppResult<Option<TrackId>> {
    let target = FolderPath::new(folder)?;
    self.while_not_scanning(|| {
      let library = self.registered_folders()?;
      let root = library.folders().iter().find(|f| **f == target).ok_or(LibraryError::NotInLibrary)?;
      self.files.copy_song(Path::new(source), root, allow_copy, &mut |path| self.index_file(root, path))
    })
  }

  /// Indexes one new file of a library folder at once, without a scan, and returns its track.
  pub fn index_file(&self, folder: &FolderPath, path: &Path) -> AppResult<TrackId> {
    let file = self
      .files
      .file(path)
      .ok_or_else(|| AppError::Fetch(format!("{} was not written", path.display())))?;
    let track = self
      .files
      .read(&file)
      .ok_or_else(|| AppError::Fetch(format!("{} cannot be read as audio", path.display())))?;
    self.index.index_tracks(folder, &[track])?;
    let id = self.index.track_at(&file.path)?;
    self.notifier.library_changed();
    Ok(id)
  }

  /// Updates the library after files were removed from disk.
  pub fn mark_files_missing(&self, paths: &[String]) -> AppResult<()> {
    self.index.drop_files(paths)?;
    self.notifier.library_changed();
    Ok(())
  }

  /// Indexes new and modified files of every folder and drops vanished ones; a request during a running scan
  /// makes that scan go over the folders once more instead of starting a second one.
  pub fn scan(&self) -> AppResult<()> {
    self.rescan.store(true, Ordering::Release);
    if self.scanning.swap(true, Ordering::AcqRel) {
      return Ok(());
    }
    let mut result = Ok(());
    while self.rescan.swap(false, Ordering::AcqRel) {
      result = self.while_not_scanning(|| self.scan_once());
      // even a failed scan may have committed some batches
      self.notifier.library_changed();
    }
    self.scanning.store(false, Ordering::Release);
    result
  }

  /// Keeps a metadata edit and its index commit together with respect to scans.
  pub fn while_not_scanning<T>(&self, work: impl FnOnce() -> T) -> T {
    let _files = self.scanning_files.lock().unwrap_or_else(PoisonError::into_inner);
    work()
  }

  fn scan_once(&self) -> AppResult<()> {
    let library = self.registered_folders()?;
    let mut changed = false;
    self.scan_folders(library.folders().iter(), true, &mut changed)
  }

  pub fn registered_folders(&self) -> AppResult<LibraryFolders> {
    self.folders.load_folders()
  }

  /// Refreshes the selected library roots without showing scan progress for background work.
  pub fn refresh_folders(&self, paths: &HashSet<PathBuf>) -> AppResult<()> {
    let mut changed = false;
    let result = self.while_not_scanning(|| {
      let library = self.registered_folders()?;
      let folders = library.folders().iter().filter(|folder| paths.contains(folder.as_path()));
      let mut result = Ok(());
      for folder in folders {
        let scan = self.scan_folders(std::iter::once(folder), false, &mut changed);
        result = result.and(scan);
      }
      result
    });
    if changed {
      self.notifier.library_changed();
    }
    result
  }

  fn scan_folders<'a>(
    &self,
    folders: impl Iterator<Item = &'a FolderPath>,
    report_progress: bool,
    changed: &mut bool,
  ) -> AppResult<()> {
    let found: Vec<_> = folders.map(|folder| (folder, self.files.list(folder))).collect();
    let total = count(found.iter().map(|(_, listing)| listing.files.len()).sum());
    let mut done = 0u32;
    if report_progress {
      self.notifier.scan_progress(done, total);
    }

    for (folder, listing) in found {
      let mut indexed: HashMap<String, i64> = self
        .index
        .indexed_files(folder)?
        .into_iter()
        .map(|file| (file.path, file.modified))
        .collect();
      let mut batch = Vec::with_capacity(BATCH);
      for file in listing.files {
        let unchanged = indexed.remove(&file.path) == Some(file.modified);
        if !unchanged && let Some(track) = self.files.read(&file) {
          batch.push(track);
        }
        done += 1;
        if done.is_multiple_of(BATCH as u32) {
          self.index.index_tracks(folder, &batch)?;
          *changed |= !batch.is_empty();
          batch.clear();
          if report_progress {
            self.notifier.scan_progress(done, total);
          }
        }
      }
      self.index.index_tracks(folder, &batch)?;
      *changed |= !batch.is_empty();
      if (report_progress || listing.complete) && !indexed.is_empty() {
        let vanished: Vec<String> = indexed.into_keys().collect();
        self.index.drop_files(&vanished)?;
        *changed = true;
      }
    }
    if report_progress {
      self.notifier.scan_progress(total, total);
    }
    Ok(())
  }
}

fn count(n: usize) -> u32 {
  u32::try_from(n).unwrap_or(u32::MAX)
}
