use std::sync::{Arc, Mutex};

use super::downloads::now;
use super::error::{AppError, AppResult};
use super::ports::PlaylistRepository;
use crate::domain::ids::{PlaylistId, TrackId};
use crate::domain::playlist::{AddOutcome, Playlist, PlaylistName};

/// Playlist changes, each one a load → domain action → save round trip on the playlist aggregate.
pub struct PlaylistService {
  playlists: Arc<dyn PlaylistRepository>,
  changes: Mutex<()>,
}

impl PlaylistService {
  pub fn new(playlists: Arc<dyn PlaylistRepository>) -> Self {
    Self {
      playlists,
      changes: Mutex::new(()),
    }
  }

  /// `cover` is a path `CoverService::import` returned, or none to let the songs' art stand in.
  pub fn create(&self, name: &str, cover: Option<&str>) -> AppResult<PlaylistId> {
    self.playlists.create_playlist(&PlaylistName::new(name)?, cover)
  }

  /// Renames the playlist and sets its cover, which takes the same values as in `create`.
  pub fn edit(&self, id: PlaylistId, name: &str, cover: Option<String>) -> AppResult<()> {
    let name = PlaylistName::new(name)?;
    self.change(id, |playlist| {
      playlist.rename(name);
      playlist.change_cover(cover);
      Ok(())
    })
  }

  /// Remembers that playback just started from the playlist, which orders it among the recently played.
  pub fn played(&self, id: PlaylistId) -> AppResult<()> {
    self.playlists.mark_playlist_played(id, now())
  }

  pub fn delete(&self, id: PlaylistId) -> AppResult<()> {
    let _change = self
      .changes
      .lock()
      .map_err(|error| AppError::Storage(error.to_string()))?;
    self.playlists.delete_playlist(id)
  }

  pub fn add_tracks(&self, id: PlaylistId, tracks: &[TrackId]) -> AppResult<AddOutcome> {
    self.change(id, |playlist| Ok(playlist.add(tracks)))
  }

  pub fn remove_tracks(&self, id: PlaylistId, tracks: &[TrackId]) -> AppResult<()> {
    self.change(id, |playlist| Ok(playlist.remove(tracks)?))
  }

  pub fn move_track(&self, id: PlaylistId, track: TrackId, to: u32) -> AppResult<()> {
    self.change(id, |playlist| Ok(playlist.move_track(track, to as usize)?))
  }

  fn change<T>(&self, id: PlaylistId, change: impl FnOnce(&mut Playlist) -> AppResult<T>) -> AppResult<T> {
    let _change = self
      .changes
      .lock()
      .map_err(|error| AppError::Storage(error.to_string()))?;
    let mut playlist = self.playlists.load_playlist(id)?;
    let outcome = change(&mut playlist)?;
    self.playlists.save_playlist(&playlist)?;
    Ok(outcome)
  }
}
