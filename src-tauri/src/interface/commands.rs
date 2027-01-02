use crate::domain::tags::LyricVersion;
use std::collections::HashMap;
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use super::cli::Scenario;
use crate::domain::download::Service;
use crate::application::covers::CoverService;
use crate::application::downloads::{DownloadRequest, DownloadService};
use crate::application::error::{AppError, AppResult};
use crate::application::home;
use crate::application::library::LibraryService;
use crate::application::lyrics::LyricsService;
use crate::application::pins::PinService;
use crate::application::playback::{PlayerCommand, PlayerHandle};
use crate::application::playlists::PlaylistService;
use crate::application::ports::{LibraryQueries, WindowSettingsStore};
use crate::application::tag_search::{TagSearchQuery, TagSearchService};
use crate::application::tags::{AlbumEdit, AlbumEditOutcome, ArtistEdit, ArtistEditOutcome, ArtistWriters, TagService, TrackEdit};
use crate::application::transcription::TranscriptionService;
use crate::application::views::*;
use crate::domain::chapters::TrackChapter;
use crate::domain::ids::{AlbumId, ArtistId, DownloadId, FolderId, PlaylistId, TrackId};
use crate::domain::pins::PinTarget;
use crate::domain::playback::{Crossfade, PlaybackContext, QueueKey, RepeatMode, Volume};
use crate::domain::playlist::AddOutcome;

/// Everything the commands reach, wired once at startup.
pub struct AppState {
  pub library: Arc<LibraryService>,
  pub playlists: Arc<PlaylistService>,
  pub pins: Arc<PinService>,
  pub covers: Arc<CoverService>,
  pub tags: Arc<TagService>,
  pub tag_search: Arc<TagSearchService>,
  pub lyrics: Arc<LyricsService>,
  pub transcription: Option<Arc<TranscriptionService>>,
  pub downloads: Arc<DownloadService>,
  pub queries: Arc<dyn LibraryQueries>,
  pub player: Arc<PlayerHandle>,
  pub window_settings: Arc<dyn WindowSettingsStore>,
  pub scenario: Option<Scenario>,
  #[cfg(windows)]
  pub(crate) drag_preparation: super::file_drag_preview::DragPreparation,
}

type Ctx<'a> = State<'a, AppState>;

#[tauri::command]
#[specta::specta]
pub fn start_transcription(state: Ctx<'_>, id: TrackId, mode: TranscriptionMode) {
  if let Some(service) = &state.transcription {
    service.start(id, mode);
  }
}

#[tauri::command]
#[specta::specta]
pub fn transcription_stage(state: Ctx<'_>, id: TrackId) -> Option<TranscriptionView> {
  state.transcription.as_ref()?.view(id)
}

#[tauri::command]
#[specta::specta]
pub fn list_transcriptions(state: Ctx<'_>) -> Vec<TranscriptionTask> {
  state.transcription.as_ref().map_or_else(Vec::new, |service| service.tasks())
}

#[tauri::command]
#[specta::specta]
pub fn dismiss_transcription(state: Ctx<'_>, id: TrackId) {
  if let Some(service) = &state.transcription {
    service.dismiss(id);
  }
}

#[tauri::command]
#[specta::specta]
pub fn cancel_transcription(state: Ctx<'_>, id: TrackId) {
  if let Some(service) = &state.transcription {
    service.cancel(id);
  }
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_transcription_download(state: Ctx<'_>, tool: Tool) -> AppResult<()> {
  let Some(transcription) = state.transcription.clone() else {
    return Ok(());
  };
  blocking(move || {
    transcription.cancel_transcription_download(tool);
    Ok(())
  })
  .await
}

#[tauri::command]
#[specta::specta]
pub async fn download_qwen(state: Ctx<'_>, tool: Tool) -> AppResult<()> {
  let Some(transcription) = state.transcription.clone() else {
    return Ok(());
  };
  blocking(move || transcription.download_qwen(tool)).await
}

#[tauri::command]
#[specta::specta]
pub async fn set_artist_cover(state: Ctx<'_>, id: ArtistId, cover: Option<String>) -> AppResult<()> {
  let library = state.library.clone();
  blocking(move || library.set_artist_cover(id, cover.as_deref())).await
}

/// Runs a blocking use case off the async runtime, so storage and disk work never stall the webview.
async fn blocking<T: Send + 'static>(job: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
  tauri::async_runtime::spawn_blocking(job)
    .await
    .map_err(|e| AppError::Storage(e.to_string()))?
}

fn queries(state: &AppState) -> Arc<dyn LibraryQueries> {
  state.queries.clone()
}

#[tauri::command]
#[specta::specta]
pub fn get_scenario(state: Ctx<'_>) -> Option<Scenario> {
  state.scenario
}

#[tauri::command]
#[specta::specta]
pub async fn list_folders(state: Ctx<'_>) -> AppResult<Vec<Folder>> {
  let (q, library) = (queries(&state), state.library.clone());
  blocking(move || Ok(library.mark_system(q.folders()?))).await
}

#[tauri::command]
#[specta::specta]
pub async fn get_folder(state: Ctx<'_>, id: FolderId) -> AppResult<FolderDetail> {
  let (q, library) = (queries(&state), state.library.clone());
  blocking(move || {
    let FolderDetail { folder, mut tracks } = q.folder(id)?;
    library.read_file_creation_times(&mut tracks);
    let folder = library.mark_system(vec![folder]).remove(0);
    Ok(FolderDetail { folder, tracks })
  })
  .await
}

#[tauri::command]
#[specta::specta]
pub async fn import_candidate(state: Ctx<'_>, source: String) -> AppResult<ImportCandidate> {
  let library = state.library.clone();
  blocking(move || library.import_candidate(&source)).await
}

#[tauri::command]
#[specta::specta]
pub async fn import_song(state: Ctx<'_>, folder: String, source: String, allow_copy: bool) -> AppResult<Option<Track>> {
  let (q, library) = (queries(&state), state.library.clone());
  blocking(move || {
    let Some(id) = library.import_song(&folder, &source, allow_copy)? else {
      return Ok(None);
    };
    let track = q.tracks_by_ids(&[id])?.pop().ok_or(AppError::NotFound(crate::application::error::Missing::Track(id)))?;
    Ok(Some(track))
  })
  .await
}

/// Adds a folder to the library and scans it.
#[tauri::command]
#[specta::specta]
pub async fn add_folder(state: Ctx<'_>, path: String) -> AppResult<()> {
  let library = state.library.clone();
  blocking(move || {
    library.add_folder(&path)?;
    library.scan()
  })
  .await
}

#[tauri::command]
#[specta::specta]
pub async fn remove_folder(state: Ctx<'_>, path: String) -> AppResult<()> {
  let library = state.library.clone();
  blocking(move || library.remove_folder(&path)).await
}

/// Hides a folder's songs from the library and the queue, or shows them again.
#[tauri::command]
#[specta::specta]
pub async fn set_folder_hidden(state: Ctx<'_>, path: String, hidden: bool) -> AppResult<()> {
  let (library, player) = (state.library.clone(), state.player.clone());
  blocking(move || {
    library.set_folder_hidden(&path, hidden)?;
    if hidden {
      player.send(PlayerCommand::Prune);
    }
    Ok(())
  })
  .await
}

#[tauri::command]
#[specta::specta]
pub async fn scan_library(state: Ctx<'_>) -> AppResult<()> {
  let library = state.library.clone();
  blocking(move || library.scan()).await
}

#[tauri::command]
#[specta::specta]
pub async fn list_tracks(state: Ctx<'_>, include_file_creation_times: Option<bool>) -> AppResult<Vec<Track>> {
  let q = queries(&state);
  let library = state.library.clone();
  blocking(move || {
    let mut tracks = q.tracks()?;
    if include_file_creation_times == Some(true) {
      library.read_file_creation_times(&mut tracks);
    }
    Ok(tracks)
  })
  .await
}

#[tauri::command]
#[specta::specta]
pub async fn list_albums(state: Ctx<'_>) -> AppResult<Vec<Album>> {
  let q = queries(&state);
  blocking(move || q.albums()).await
}

#[tauri::command]
#[specta::specta]
pub async fn get_album(state: Ctx<'_>, id: AlbumId) -> AppResult<AlbumDetail> {
  let q = queries(&state);
  blocking(move || q.album(id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn list_artists(state: Ctx<'_>) -> AppResult<Vec<Artist>> {
  let q = queries(&state);
  blocking(move || q.artists()).await
}

#[tauri::command]
#[specta::specta]
pub async fn list_genres(state: Ctx<'_>) -> AppResult<Vec<Genre>> {
  let q = queries(&state);
  blocking(move || q.genres()).await
}

#[tauri::command]
#[specta::specta]
pub async fn get_artist_genres(state: Ctx<'_>, artist: String, exclude: TrackId) -> AppResult<Vec<String>> {
  let q = queries(&state);
  blocking(move || q.artist_genres(&artist, exclude)).await
}

#[tauri::command]
#[specta::specta]
pub async fn get_artist_writers(state: Ctx<'_>, artist: String, exclude: TrackId) -> AppResult<ArtistWriters> {
  let tags = state.tags.clone();
  blocking(move || tags.artist_writers(&artist, exclude)).await
}

#[tauri::command]
#[specta::specta]
pub async fn get_genre_tracks(state: Ctx<'_>, name: String) -> AppResult<Vec<Track>> {
  let q = queries(&state);
  blocking(move || q.genre_tracks(&name)).await
}

#[tauri::command]
#[specta::specta]
pub async fn get_artist(state: Ctx<'_>, id: ArtistId) -> AppResult<ArtistDetail> {
  let q = queries(&state);
  blocking(move || q.artist(id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn list_playlists(state: Ctx<'_>) -> AppResult<Vec<Playlist>> {
  let q = queries(&state);
  blocking(move || q.playlists()).await
}

/// The home page: what was played last and the songs added last.
#[tauri::command]
#[specta::specta]
pub async fn get_home(state: Ctx<'_>) -> AppResult<Home> {
  let q = queries(&state);
  blocking(move || home::home(q.as_ref())).await
}

#[tauri::command]
#[specta::specta]
pub async fn get_playlist(state: Ctx<'_>, id: PlaylistId) -> AppResult<PlaylistDetail> {
  let q = queries(&state);
  blocking(move || q.playlist(id)).await
}

/// The playlists that already hold the song, which its add to playlist menu greys out.
#[tauri::command]
#[specta::specta]
pub async fn playlists_with_track(state: Ctx<'_>, track_id: TrackId) -> AppResult<Vec<PlaylistId>> {
  let q = queries(&state);
  blocking(move || q.playlists_with_track(track_id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn create_playlist(state: Ctx<'_>, name: String, cover: Option<String>) -> AppResult<PlaylistId> {
  let playlists = state.playlists.clone();
  blocking(move || playlists.create(&name, cover.as_deref())).await
}

/// Sets the name and the picked cover of a playlist; a null cover lets its songs' art stand in.
#[tauri::command]
#[specta::specta]
pub async fn edit_playlist(state: Ctx<'_>, id: PlaylistId, name: String, cover: Option<String>) -> AppResult<()> {
  let playlists = state.playlists.clone();
  blocking(move || playlists.edit(id, &name, cover)).await
}

/// Stores a square copy of the image file at `file` and returns the copy's path, for a playlist's or a download's cover.
#[tauri::command]
#[specta::specta]
pub async fn import_cover(state: Ctx<'_>, file: String) -> AppResult<String> {
  let covers = state.covers.clone();
  blocking(move || covers.import(&file)).await
}

/// The colour that covers most of the image at `file`, as `#rrggbb`, which pages tint their header with.
#[tauri::command]
#[specta::specta]
pub async fn cover_color(state: Ctx<'_>, file: String) -> AppResult<String> {
  let covers = state.covers.clone();
  blocking(move || covers.color(&file)).await
}

/// A few harmonious colours of the image at `file`, as `#rrggbb`, strongest first, which the lyrics background flows
/// with.
#[tauri::command]
#[specta::specta]
pub async fn cover_palette(state: Ctx<'_>, file: String) -> AppResult<Vec<String>> {
  let covers = state.covers.clone();
  blocking(move || covers.palette(&file)).await
}

/// Variants of a song's tags and covers from online music databases, looked up by the tags the edit form holds now.
#[tauri::command]
#[specta::specta]
pub async fn search_tags(state: Ctx<'_>, id: TrackId, query: TagSearchQuery) -> AppResult<TagSearch> {
  let search = state.tag_search.clone();
  blocking(move || search.search(id, &query)).await
}

/// Downloads a cover the tag search found and stores it, returning its path for the edit form to set.
#[tauri::command]
#[specta::specta]
pub async fn import_found_cover(state: Ctx<'_>, url: String) -> AppResult<String> {
  let search = state.tag_search.clone();
  blocking(move || search.import_cover(&url)).await
}

/// Lyrics of a song, from its file or else looked up on LRCLIB.
#[tauri::command]
#[specta::specta]
pub async fn track_lyrics(state: Ctx<'_>, id: TrackId) -> AppResult<crate::application::views::SongLyrics> {
  let lyrics = state.lyrics.clone();
  blocking(move || lyrics.lyrics(id)).await
}

/// The texts available locally for the library's songs.
#[tauri::command]
#[specta::specta]
pub async fn search_lyrics(state: Ctx<'_>) -> AppResult<Vec<SearchLyrics>> {
  let lyrics = state.lyrics.clone();
  blocking(move || lyrics.search_lyrics()).await
}

/// LRCLIB texts for the lyrics editor, closest in duration first.
#[tauri::command]
#[specta::specta]
pub async fn lyrics_matches(state: Ctx<'_>, id: TrackId) -> AppResult<Vec<LyricsMatch>> {
  let lyrics = state.lyrics.clone();
  blocking(move || lyrics.matches(id)).await
}

/// What LRCLIB has for a song whose file holds other lyrics, if anything.
#[tauri::command]
#[specta::specta]
pub async fn lrclib_lyrics(state: Ctx<'_>, id: TrackId) -> AppResult<Option<LyricsView>> {
  let lyrics = state.lyrics.clone();
  blocking(move || lyrics.lrclib_lyrics(id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn lyric_languages(state: Ctx<'_>, artist: String, id: TrackId) -> AppResult<Vec<String>> {
  let lyrics = state.lyrics.clone();
  blocking(move || lyrics.languages(&artist, id)).await
}

/// Saves the edited list only if the file still contains the versions shown.
#[tauri::command]
#[specta::specta]
pub async fn save_lyrics(state: Ctx<'_>, id: TrackId, expected: Vec<LyricVersion>, versions: Vec<LyricVersion>) -> AppResult<()> {
  let lyrics = state.lyrics.clone();
  blocking(move || lyrics.save(id, &expected, &versions)).await
}

/// Tags of a song as the edit dialog shows them.
#[tauri::command]
#[specta::specta]
pub async fn track_tags(state: Ctx<'_>, id: TrackId) -> AppResult<TrackTags> {
  let tags = state.tags.clone();
  blocking(move || tags.tags(id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn track_file_info(state: Ctx<'_>, id: TrackId) -> AppResult<TrackFileInfo> {
  let tags = state.tags.clone();
  blocking(move || tags.file_info(id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn track_chapters(state: Ctx<'_>, id: TrackId) -> AppResult<Option<Vec<TrackChapter>>> {
  let tags = state.tags.clone();
  blocking(move || tags.chapters(id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn chapter_preview_file(state: Ctx<'_>, window: tauri::WebviewWindow, id: TrackId) -> AppResult<String> {
  use tauri::Manager;

  let tags = state.tags.clone();
  let scope = window.asset_protocol_scope();
  blocking(move || {
    let path = tags.chapter_preview_file(id)?;
    scope.allow_file(&path).map_err(|error| AppError::Audio(error.to_string()))?;
    Ok(path)
  }).await
}

#[tauri::command]
#[specta::specta]
pub async fn edit_track_chapters(state: Ctx<'_>, id: TrackId, chapters: Vec<TrackChapter>) -> AppResult<()> {
  let tags = state.tags.clone();
  let library = state.library.clone();
  blocking(move || library.while_not_scanning(|| tags.edit_chapters(id, chapters))).await
}

/// Rewrites a song's tags; a playing song resumes where it was once its file is written.
#[tauri::command]
#[specta::specta]
pub async fn edit_track(state: Ctx<'_>, id: TrackId, edit: TrackEdit) -> AppResult<()> {
  let tags = state.tags.clone();
  blocking(move || tags.edit(id, edit)).await
}

/// Rewrites an album's tags after any merge has been confirmed.
#[tauri::command]
#[specta::specta]
pub async fn edit_album(state: Ctx<'_>, id: AlbumId, edit: AlbumEdit) -> AppResult<AlbumEditOutcome> {
  let tags = state.tags.clone();
  let library = state.library.clone();
  blocking(move || library.while_not_scanning(|| tags.edit_album(id, edit))).await
}

#[tauri::command]
#[specta::specta]
pub async fn edit_artist(state: Ctx<'_>, id: ArtistId, edit: ArtistEdit) -> AppResult<ArtistEditOutcome> {
  let tags = state.tags.clone();
  let library = state.library.clone();
  blocking(move || library.while_not_scanning(|| tags.edit_artist(id, edit))).await
}

/// Renames a genre in each library audio file that contains it.
#[tauri::command]
#[specta::specta]
pub async fn rename_genre(state: Ctx<'_>, name: String, new_name: String) -> AppResult<()> {
  let tags = state.tags.clone();
  blocking(move || tags.rename_genre(&name, &new_name)).await
}

/// Adds a genre to the selected library audio files.
#[tauri::command]
#[specta::specta]
pub async fn add_to_genre(state: Ctx<'_>, name: String, track_ids: Vec<TrackId>) -> AppResult<()> {
  let tags = state.tags.clone();
  let library = state.library.clone();
  blocking(move || library.while_not_scanning(|| tags.add_to_genre(&name, track_ids))).await
}

/// Puts the available song files on the clipboard in one file list.
#[tauri::command]
#[specta::specta]
pub async fn copy_track_files(state: Ctx<'_>, ids: Vec<TrackId>) -> AppResult<()> {
  let (q, library) = (queries(&state), state.library.clone());
  blocking(move || {
    let paths = library.available_track_files(q.tracks_by_ids(&ids)?.into_iter().map(|track| track.path));
    if paths.is_empty() {
      return Err(AppError::Clipboard("The song file is no longer available".into()));
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    return arboard::Clipboard::new()
      .and_then(|mut clipboard| clipboard.set().file_list(&paths))
      .map_err(|error| AppError::Clipboard(error.to_string()));

    #[cfg(any(target_os = "android", target_os = "ios"))]
    Err(AppError::Clipboard("Copying files is unavailable on this operating system".into()))
  })
  .await
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DragArtwork {
  pub(super) kind: DragArtworkKind,
  pub(super) covers: Vec<String>,
  pub(super) grid: bool,
}

#[derive(Clone, Copy, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(super) enum DragArtworkKind {
  Track,
  Album,
  Artist,
  Playlist,
  Genre,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FileDragSource {
  Tracks { ids: Vec<TrackId> },
  Playlist { id: PlaylistId },
}

#[cfg(windows)]
async fn prepare_drag_files(
  state: &AppState,
  source: FileDragSource,
  gesture: Option<&str>,
) -> AppResult<Arc<super::file_drag_preview::PreparedDrag>> {
  let (q, library) = (queries(state), state.library.clone());
  state
    .drag_preparation
    .get_or_prepare_paths(gesture, blocking(move || {
      let paths = match source {
        FileDragSource::Tracks { ids } => q.track_paths_by_ids(&ids)?,
        FileDragSource::Playlist { id } => q.playlist_track_paths(id)?,
      };
      let paths = library.available_track_files(paths);
      if paths.is_empty() {
        return Err(AppError::FileDrag("The song file is no longer available".into()));
      }
      Ok(super::file_drag_preview::PreparedDrag::new(paths))
    }))
    .await
}

#[cfg(windows)]
async fn prepare_drag_preview(
  prepared: &super::file_drag_preview::PreparedDrag,
  window: &tauri::WebviewWindow,
  artwork: DragArtwork,
) -> AppResult<image::RgbaImage> {
  use tauri::Manager;

  let scope = window.asset_protocol_scope();
  prepared
    .get_or_render_preview(blocking(move || Ok(super::file_drag_preview::render(artwork, &scope))))
    .await
}

/// Prepares the audio files and artwork ahead of the system drag.
#[tauri::command]
#[specta::specta]
pub async fn prepare_track_drag(
  state: Ctx<'_>,
  window: tauri::WebviewWindow,
  source: FileDragSource,
  artwork: DragArtwork,
  gesture: String,
) -> AppResult<()> {
  #[cfg(windows)]
  {
    let prepared = prepare_drag_files(&state, source, Some(&gesture)).await?;
    prepare_drag_preview(&prepared, &window, artwork).await?;
  }

  #[cfg(not(windows))]
  let _ = (state, window, source, artwork, gesture);

  Ok(())
}

/// Starts a system drag of the available audio files with a preview of their artwork.
#[tauri::command]
#[specta::specta]
pub async fn drag_track_files(
  state: Ctx<'_>,
  window: tauri::WebviewWindow,
  source: FileDragSource,
  artwork: DragArtwork,
  gesture: Option<String>,
  pixels: Option<Vec<String>>,
) -> AppResult<()> {
  #[cfg(windows)]
  {
    let prepared = prepare_drag_files(&state, source, gesture.as_deref()).await?;
    let kind = artwork.kind;
    let loaded_preview = pixels
      .as_deref()
      .and_then(|pixels| super::file_drag_preview::render_loaded(&artwork, pixels));
    let preview = if let Some(preview) = loaded_preview {
      preview
    } else if artwork.covers.is_empty() {
      super::file_drag_preview::fallback_preview(kind)
    } else {
      prepare_drag_preview(&prepared, &window, artwork)
        .await
        .unwrap_or_else(|_| super::file_drag_preview::fallback_preview(kind))
    };

    let (finished, mut result) = tauri::async_runtime::channel(1);
    let source = window.clone();
    window
      .run_on_main_thread(move || {
        let drag = source
          .hwnd()
          .map_err(|error| AppError::FileDrag(error.to_string()))
          .and_then(|hwnd| {
            crate::infrastructure::file_drag::drag_files(windows::Win32::Foundation::HWND(hwnd.0), &prepared.paths, preview)
              .map_err(|error| AppError::FileDrag(error.to_string()))
          });
        let _ = finished.try_send(drag);
      })
      .map_err(|error| AppError::FileDrag(error.to_string()))?;
    result.recv().await.unwrap_or(Ok(()))
  }

  #[cfg(not(windows))]
  {
    let _ = (state, window, source, artwork, gesture, pixels);
    Ok(())
  }
}

/// Moves available song files to the Recycle Bin and updates the playable library.
#[tauri::command]
#[specta::specta]
pub async fn recycle_track_files(state: Ctx<'_>, ids: Vec<TrackId>) -> AppResult<()> {
  #[cfg(windows)]
  {
    let (q, library, player) = (queries(&state), state.library.clone(), state.player.clone());
    blocking(move || {
      library.while_not_scanning(|| {
        let mut removed = Vec::new();
        let mut failure = None;
        for track in q.tracks_by_ids(&ids)? {
          let path = std::path::Path::new(&track.path);
          match path.symlink_metadata() {
            Ok(metadata) if metadata.is_file() => match super::recycle_bin::move_file(path) {
              Ok(()) => removed.push(track.path),
              Err(error) => {
                failure.get_or_insert(error);
              }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => removed.push(track.path),
            Err(error) => {
              failure.get_or_insert_with(|| AppError::SongFile(error.to_string()));
            }
            Ok(_) => {}
          }
        }
        if !removed.is_empty() {
          library.mark_files_missing(&removed)?;
          player.send(PlayerCommand::Prune);
        }
        match failure {
          Some(error) => Err(error),
          None if removed.is_empty() => Err(AppError::SongFile("The song file is no longer available".into())),
          None => Ok(()),
        }
      })
    })
    .await
  }

  #[cfg(not(windows))]
  {
    let _ = (state, ids);
    Err(AppError::SongFile("Moving songs to the Recycle Bin is available on Windows".into()))
  }
}

/// Pins a playlist, album or artist first among the pinned of its list.
#[tauri::command]
#[specta::specta]
pub async fn pin(state: Ctx<'_>, target: PinTarget) -> AppResult<()> {
  let pins = state.pins.clone();
  blocking(move || pins.pin(target)).await
}

#[tauri::command]
#[specta::specta]
pub async fn unpin(state: Ctx<'_>, target: PinTarget) -> AppResult<()> {
  let pins = state.pins.clone();
  blocking(move || pins.unpin(target)).await
}

/// Moves a pinned item to place `to` among the pinned of its list.
#[tauri::command]
#[specta::specta]
pub async fn move_pin(state: Ctx<'_>, target: PinTarget, to: u32) -> AppResult<()> {
  let pins = state.pins.clone();
  blocking(move || pins.move_pin(target, to)).await
}

#[tauri::command]
#[specta::specta]
pub async fn delete_playlist(state: Ctx<'_>, id: PlaylistId) -> AppResult<()> {
  let playlists = state.playlists.clone();
  blocking(move || playlists.delete(id)).await
}

/// Appends tracks the playlist does not have yet and reports how many were skipped as already present.
#[tauri::command]
#[specta::specta]
pub async fn add_to_playlist(state: Ctx<'_>, id: PlaylistId, track_ids: Vec<TrackId>) -> AppResult<AddOutcome> {
  let playlists = state.playlists.clone();
  blocking(move || playlists.add_tracks(id, &track_ids)).await
}

#[tauri::command]
#[specta::specta]
pub async fn remove_from_playlist(state: Ctx<'_>, id: PlaylistId, track_ids: Vec<TrackId>) -> AppResult<()> {
  let playlists = state.playlists.clone();
  blocking(move || playlists.remove_tracks(id, &track_ids)).await
}

#[tauri::command]
#[specta::specta]
pub async fn move_playlist_track(state: Ctx<'_>, id: PlaylistId, track_id: TrackId, to: u32) -> AppResult<()> {
  let playlists = state.playlists.clone();
  blocking(move || playlists.move_track(id, track_id, to)).await
}

#[tauri::command]
#[specta::specta]
pub fn get_player_state(state: Ctx<'_>) -> PlayerState {
  state.player.state()
}

/// Plays a view's tracks in its order, or in `order` when the view is sorted, starting at `start_track_id` or at the first track.
#[tauri::command]
#[specta::specta]
pub async fn play(
  state: Ctx<'_>,
  context: PlaybackContext,
  start_track_id: Option<TrackId>,
  order: Option<Vec<TrackId>>,
) -> AppResult<()> {
  let (player, q, playlists) = (state.player.clone(), queries(&state), state.playlists.clone());
  blocking(move || {
    let playlist_id = match &context {
      PlaybackContext::Playlist { id } => Some(*id),
      _ => None,
    };
    player.play(q.as_ref(), context, start_track_id, order.as_deref())?;
    playlist_id.map_or(Ok(()), |id| playlists.played(id))
  })
  .await
}

#[tauri::command]
#[specta::specta]
pub async fn play_linked_track(state: Ctx<'_>, track_id: TrackId) -> AppResult<()> {
  let (player, q) = (state.player.clone(), queries(&state));
  blocking(move || player.play_immediately(q.as_ref(), track_id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn enqueue_tracks(state: Ctx<'_>, track_ids: Vec<TrackId>) -> AppResult<()> {
  let (player, q) = (state.player.clone(), queries(&state));
  blocking(move || player.enqueue(q.as_ref(), &track_ids)).await
}

#[tauri::command]
#[specta::specta]
pub fn queue_online(state: Ctx<'_>, songs: Vec<crate::application::views::OnlineSong>, play: bool) {
  if !songs.is_empty() { state.player.send(PlayerCommand::Online(songs, play)); }
}

#[tauri::command]
#[specta::specta]
pub fn play_queue_entry(state: Ctx<'_>, key: QueueKey) {
  state.player.send(PlayerCommand::Jump(key));
}

#[tauri::command]
#[specta::specta]
pub fn remove_from_queue(state: Ctx<'_>, key: QueueKey) {
  state.player.send(PlayerCommand::Remove(key));
}

#[tauri::command]
#[specta::specta]
pub fn toggle_playback(state: Ctx<'_>) {
  state.player.send(PlayerCommand::Toggle);
}

#[tauri::command]
#[specta::specta]
pub async fn set_playback_preview(state: Ctx<'_>, active: bool, resume: bool) -> AppResult<bool> {
  let player = state.player.clone();
  blocking(move || Ok(player.set_preview_active(active, resume))).await
}

#[tauri::command]
#[specta::specta]
pub fn next_track(state: Ctx<'_>) {
  state.player.send(PlayerCommand::Next);
}

#[tauri::command]
#[specta::specta]
pub fn previous_track(state: Ctx<'_>) {
  state.player.send(PlayerCommand::Previous);
}

#[tauri::command]
#[specta::specta]
pub async fn seek(app: AppHandle, position_ms: u32) {
  let player = app.state::<AppState>().player.clone();
  let _ = tauri::async_runtime::spawn_blocking(move || player.seek(position_ms)).await;
}

#[tauri::command]
#[specta::specta]
pub fn set_volume(state: Ctx<'_>, volume: u8) -> AppResult<()> {
  state.player.send(PlayerCommand::SetVolume(Volume::new(volume)?));
  Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn adjust_volume(state: Ctx<'_>, step: i8) {
  state.player.send(PlayerCommand::AdjustVolume(step));
}

#[tauri::command]
#[specta::specta]
pub fn set_shuffle(state: Ctx<'_>, shuffle: bool) {
  state.player.send(PlayerCommand::SetShuffle(shuffle));
}

#[tauri::command]
#[specta::specta]
pub fn set_muted(state: Ctx<'_>, muted: bool) {
  state.player.send(PlayerCommand::SetMuted(muted));
}

#[tauri::command]
#[specta::specta]
pub fn set_repeat(state: Ctx<'_>, repeat: RepeatMode) {
  state.player.send(PlayerCommand::SetRepeat(repeat));
}

/// Turns the short fades as songs start, stop, pause and resume on or off.
#[tauri::command]
#[specta::specta]
pub fn set_fades(state: Ctx<'_>, fades: bool) {
  state.player.send(PlayerCommand::SetFades(fades));
}

/// Sets how many seconds the end of a song and the start of the next play over each other; zero turns it off.
#[tauri::command]
#[specta::specta]
pub fn set_crossfade(state: Ctx<'_>, seconds: u8) -> AppResult<()> {
  state.player.send(PlayerCommand::SetCrossfade(Crossfade::new(seconds)?));
  Ok(())
}

/// Lets Discord show the playing song on the user's profile, or stops it.
#[tauri::command]
#[specta::specta]
pub fn set_discord_status(state: Ctx<'_>, shown: bool) {
  state.player.send(PlayerCommand::SetDiscordStatus(shown));
}

#[tauri::command]
#[specta::specta]
pub fn get_window_settings(state: Ctx<'_>) -> WindowSettings {
  state.window_settings.window_settings()
}

/// Makes closing the window hide it to the tray, or quit the app again.
#[tauri::command]
#[specta::specta]
pub fn set_close_to_tray(state: Ctx<'_>, close_to_tray: bool) -> AppResult<WindowSettings> {
  change_window_settings(&state, |settings| settings.close_to_tray = close_to_tray)
}

/// Makes a launch by Windows at sign-in stay in the tray, or show the window.
#[tauri::command]
#[specta::specta]
pub fn set_start_hidden(state: Ctx<'_>, start_hidden: bool) -> AppResult<WindowSettings> {
  change_window_settings(&state, |settings| settings.start_hidden = start_hidden)
}

fn change_window_settings(state: &AppState, change: impl FnOnce(&mut WindowSettings)) -> AppResult<WindowSettings> {
  let mut settings = state.window_settings.window_settings();
  change(&mut settings);
  state.window_settings.save_window_settings(settings)?;
  Ok(settings)
}

#[tauri::command]
#[specta::specta]
pub fn get_download_settings(state: Ctx<'_>) -> DownloadSettingsView {
  state.downloads.settings()
}

#[tauri::command]
#[specta::specta]
pub async fn get_disabled_sources(state: Ctx<'_>) -> AppResult<Vec<Service>> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.disabled_sources()).await
}

#[tauri::command]
#[specta::specta]
pub async fn set_disabled_sources(state: Ctx<'_>, sources: Vec<Service>) -> AppResult<Vec<Service>> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.set_disabled_sources(&sources)).await
}

/// Sets the folder downloads go to; null goes back to the system Music folder.
#[tauri::command]
#[specta::specta]
pub async fn set_download_folder(state: Ctx<'_>, folder: Option<String>) -> AppResult<DownloadSettingsView> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.set_folder(folder)).await
}

/// Where files saved into `folder` (or the default folder when null) stand relative to the library.
#[tauri::command]
#[specta::specta]
pub async fn check_download_folder(state: Ctx<'_>, folder: Option<String>) -> AppResult<FolderCheck> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.check_folder(folder)).await
}

#[tauri::command]
#[specta::specta]
pub async fn get_download_tools(state: Ctx<'_>) -> AppResult<ToolsView> {
  let downloads = state.downloads.clone();
  blocking(move || Ok(downloads.tools())).await
}

/// Installs missing download tools and checks for updates once a day; progress arrives as events.
#[tauri::command]
#[specta::specta]
pub async fn prepare_downloads(state: Ctx<'_>) -> AppResult<ToolsView> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.prepare()).await
}

#[tauri::command]
#[specta::specta]
pub async fn update_download_tools(state: Ctx<'_>) -> AppResult<ToolsView> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.update_tools()).await
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_download_tools(state: Ctx<'_>) -> AppResult<()> {
  let downloads = state.downloads.clone();
  blocking(move || {
    downloads.cancel_download_tools();
    Ok(())
  })
  .await
}

/// Resolves a pasted song link to what would be downloaded.
#[tauri::command]
#[specta::specta]
pub async fn preview_download(state: Ctx<'_>, link: String) -> AppResult<DownloadPreview> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.preview(&link)).await
}

#[tauri::command]
#[specta::specta]
pub async fn preview_playlist_download(state: Ctx<'_>, link: String) -> AppResult<PlaylistPreview> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.preview_playlist(&link)).await
}

#[tauri::command]
#[specta::specta]
pub async fn preview_spotify_profile(state: Ctx<'_>, link: String) -> AppResult<SpotifyProfile> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.preview_spotify_profile(&link)).await
}

#[tauri::command]
#[specta::specta]
pub async fn start_playlist_download(
  state: Ctx<'_>,
  preview: PlaylistPreview,
  folder: Option<String>,
  destination: Option<PlaylistId>,
  save_playlist: Option<bool>,
) -> AppResult<u32> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.start_playlist(preview, folder, destination, save_playlist)).await
}

/// Songs and videos on YouTube Music matching a typed name.
#[tauri::command]
#[specta::specta]
pub async fn search_downloads(state: Ctx<'_>, query: String) -> AppResult<SongFinds> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.search(&query)).await
}

#[tauri::command]
#[specta::specta]
pub async fn search_download_song_page(
  state: Ctx<'_>,
  query: String,
  service: crate::domain::download::Service,
  cursor: Option<SongSearchCursor>,
) -> AppResult<SongSearchPage> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.search_song_page(service, &query, cursor)).await
}

#[tauri::command]
#[specta::specta]
pub async fn download_song_audio(state: Ctx<'_>, link: String) -> AppResult<SongAudio> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.song_audio(&link)).await
}

#[tauri::command]
#[specta::specta]
pub async fn search_download_playlists(state: Ctx<'_>, query: String) -> AppResult<Vec<FoundPlaylist>> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.search_playlists(&query)).await
}

#[tauri::command]
#[specta::specta]
pub async fn download_playlist_track_counts(state: Ctx<'_>, links: Vec<String>) -> AppResult<HashMap<String, u32>> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.playlist_track_counts(&links)).await
}

/// A playback address of a found song's audio, to listen to it before downloading.
#[tauri::command]
#[specta::specta]
pub async fn stream_download(state: Ctx<'_>, link: String) -> AppResult<String> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.stream(&link).map(super::preview_audio::url)).await
}

#[tauri::command]
#[specta::specta]
pub async fn start_download(state: Ctx<'_>, request: DownloadRequest) -> AppResult<DownloadId> {
  let downloads = state.downloads.clone();
  blocking(move || downloads.start(request)).await
}

#[tauri::command]
#[specta::specta]
pub fn list_downloads(state: Ctx<'_>) -> Vec<DownloadView> {
  state.downloads.downloads()
}

#[tauri::command]
#[specta::specta]
pub fn dismiss_download(state: Ctx<'_>, id: DownloadId) {
  state.downloads.dismiss(id);
}

#[tauri::command]
#[specta::specta]
pub async fn clear_finished_downloads(state: Ctx<'_>) -> AppResult<()> {
  let downloads = state.downloads.clone();
  blocking(move || {
    downloads.clear_finished();
    Ok(())
  })
  .await
}

#[tauri::command]
#[specta::specta]
pub fn cancel_download(state: Ctx<'_>, id: DownloadId) {
  state.downloads.cancel(id);
}
