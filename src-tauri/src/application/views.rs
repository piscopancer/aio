//! Read models handed to the interface; they are plain data and carry no rules.

use crate::domain::tags::LyricVersion;
use serde::Serialize;
use specta::Type;

use crate::application::error::AppError;
use crate::domain::chapters::TrackChapter;
use crate::domain::download::{AudioFormat, Service};
use crate::domain::ids::{AlbumId, ArtistId, DownloadId, FolderId, PlaylistId, TrackId};
use crate::domain::playback::{PlaybackContext, QueueKey, RepeatMode};
use crate::domain::tags::ReleaseType;

#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportCandidate {
  pub file_name: String,
  pub title: String,
  pub artists: Vec<String>,
  pub duration_ms: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
  pub id: FolderId,
  pub path: String,
  /// Songs of the folder, counted even while it is hidden.
  pub track_count: u32,
  /// The library leaves the folder's songs out, and playlists show them dimmed, until it is shown again.
  pub hidden: bool,
  /// The system music folder, which the library always reads: it can be hidden but not removed.
  pub system: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Track {
  #[serde(skip_serializing_if = "Option::is_none")]
  pub online: Option<Box<OnlineSong>>,
  pub id: TrackId,
  pub path: String,
  pub title: String,
  /// The credited artists in order, the main one first; empty when the file names none.
  pub artists: Vec<ArtistName>,
  /// The album the song is on; a song whose file names none is on no album.
  pub album_id: Option<AlbumId>,
  pub album: Option<String>,
  /// Its album's cover, or the cover of its own file when it is on no album.
  pub cover: Option<String>,
  pub track_no: Option<u32>,
  pub disc_no: Option<u32>,
  pub duration_ms: u32,
  /// File creation time in Unix seconds, when requested and available on disk.
  #[specta(type = Option<f64>)]
  pub file_created_at: Option<i64>,
  pub presence: Presence,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, Type)]
pub struct OnlineSong {
  pub song: FoundSong,
  pub query: String,
  pub source: Service,
  pub playlist: Option<FoundPlaylist>,
  pub target: Option<String>,
  pub tab: String,
}

impl OnlineSong {
  pub fn track(self) -> Track {
    let song = &self.song;
    Track {
      id: TrackId(0),
      path: song.video_url.clone(),
      title: song.title.clone(),
      artists: song.artists.iter().map(|name| ArtistName { id: ArtistId(0), name: name.clone() }).collect(),
      album_id: None, album: song.album.clone(), cover: song.cover.as_ref().map(|cover| cover.thumb.clone()),
      track_no: None, disc_no: None, duration_ms: song.duration_ms.unwrap_or_default(),
      file_created_at: None, presence: Presence::Present, online: Some(Box::new(self)),
    }
  }
}

impl Track {
  /// The credited artists in one line, as the player bar shows them.
  pub fn credit(&self) -> String {
    self
      .artists
      .iter()
      .map(|artist| artist.name.as_str())
      .collect::<Vec<_>>()
      .join(", ")
  }

  /// The credited artists and song title for a single line of text.
  #[cfg(windows)]
  pub fn credited_title(&self) -> String {
    let credit = self.credit();
    if credit.is_empty() {
      self.title.clone()
    } else {
      format!("{credit} — {}", self.title)
    }
  }
}

/// Whether a song can be played from the library; only playlists list the songs that cannot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Presence {
  Present,
  /// Its folder is hidden, until it is shown again.
  Hidden,
  /// The file left the library, until it is back.
  Missing,
}

/// An artist as a song credits it, enough to link to the artist's page.
#[derive(Debug, Clone, Serialize, Type)]
pub struct ArtistName {
  pub id: ArtistId,
  pub name: String,
}

/// Tags of one song file as the edit dialog shows them, with facts about the file next to them.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackTags {
  pub path: String,
  pub title: String,
  /// The credited artists in order; empty when the file names none.
  pub artists: Vec<String>,
  /// Empty unless the file names album artists of its own, as compilations and joint albums do.
  pub album_artists: Vec<String>,
  pub album: Option<String>,
  pub year: Option<u16>,
  pub release_type: Option<ReleaseType>,
  pub track_no: Option<u32>,
  pub disc_no: Option<u32>,
  pub genres: Vec<String>,
  pub composers: Vec<String>,
  pub lyricists: Vec<String>,
  pub comment: Option<String>,
  /// The lyrics the file's own tag holds, plain or timed as LRC; lyrics kept in a separate `.lrc` file are not among them.
  pub lyrics: Vec<LyricVersion>,
  pub id3_lyrics: bool,
  /// The file type by its extension, such as `MP3`.
  pub format: String,
  pub bitrate_kbps: Option<u32>,
  pub duration_ms: u32,
}

/// Audio properties read from the local song file.
#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackFileInfo {
  pub extension: Option<String>,
  /// The exact byte count as decimal text, so JSON consumers can preserve its precision.
  pub size_bytes: String,
  pub duration_ms: u32,
  pub container: Option<String>,
  pub embedded_cover: Option<EmbeddedCoverInfo>,
  pub audio_streams: Vec<AudioStreamInfo>,
  pub default_audio_stream_index: u32,
  pub chapters: Option<Vec<TrackChapter>>,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioStreamInfo {
  pub index: u32,
  pub duration_ms: Option<u32>,
  pub bitrate_kbps: Option<u32>,
  pub sample_rate_hz: Option<u32>,
  pub channels: Option<u32>,
  pub bit_depth: Option<u32>,
  pub codec: Option<String>,
  pub codec_profile: Option<String>,
  pub compression: Option<AudioCompression>,
  pub bitrate_mode: Option<AudioBitrateMode>,
  pub channel_layout: Option<String>,
  pub encoder: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AudioCompression {
  Lossy,
  Lossless,
  Uncompressed,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AudioBitrateMode {
  Constant,
  Variable,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedCoverInfo {
  pub format: Option<String>,
  pub dimensions: Option<(u32, u32)>,
  pub size_bytes: String,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Album {
  pub id: AlbumId,
  pub title: String,
  /// The artists the album is filed under, the first one leading; empty when its files name no artist.
  pub artists: Vec<ArtistName>,
  pub year: Option<u32>,
  /// What kind of release it is; none when its files do not say.
  pub release_type: Option<ReleaseType>,
  pub cover: Option<String>,
  pub track_count: u32,
  pub duration_ms: u32,
  /// Place among the pinned of its list, the first being 0; none when it is not pinned.
  pub pin: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Artist {
  pub id: ArtistId,
  pub name: String,
  pub cover: Option<String>,
  pub album_count: u32,
  pub track_count: u32,
  /// Place among the pinned of its list, the first being 0; none when it is not pinned.
  pub pin: Option<u32>,
}

/// A genre some songs of the library name, as their files spell it.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Genre {
  pub name: String,
  pub track_count: u32,
  /// Up to three different covers from the genre's songs.
  pub covers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
  pub id: PlaylistId,
  pub name: String,
  /// The picked image, or else the art of the first song that has any.
  pub cover: Option<String>,
  /// The picked image alone, which the edit dialog changes.
  pub own_cover: Option<String>,
  /// Up to four different covers from the playlist's songs, in playlist order.
  pub song_covers: Vec<String>,
  pub track_count: u32,
  pub duration_ms: u32,
  /// Unix seconds when the playlist was made.
  pub created_at: u32,
  /// Unix seconds when playback last started from the playlist, none when it never did.
  pub played_at: Option<u32>,
  /// Place among the pinned of its list, the first being 0; none when it is not pinned.
  pub pin: Option<u32>,
}

/// One card of a home page section.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HomeEntry {
  Track { track: Track },
  Album { album: Album },
  Artist { artist: Artist },
  Playlist { playlist: Playlist },
}

/// The sections of the home page.
#[derive(Debug, Clone, Serialize, Type)]
pub struct Home {
  /// A few songs, albums, artists and playlists mixed, the one played last first.
  pub recent: Vec<HomeEntry>,
  /// The songs added last, the newest first.
  pub added: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct AlbumDetail {
  pub album: Album,
  pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArtistDetail {
  pub artist: Artist,
  pub albums: Vec<Album>,
  /// Albums of other artists with songs that credit this one.
  pub appears_on: Vec<Album>,
  /// Every song that credits the artist, theirs or a guest spot.
  pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct PlaylistDetail {
  pub playlist: Playlist,
  pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct FolderDetail {
  pub folder: Folder,
  pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct QueueItem {
  pub key: QueueKey,
  pub track: Track,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlayerState {
  pub context: Option<PlaybackContext>,
  pub queue: Vec<QueueItem>,
  pub index: Option<u32>,
  pub is_playing: bool,
  /// Whether the main output is held silent for online preview playback.
  pub preview_active: bool,
  pub stream_loading: bool,
  pub position_ms: u32,
  /// Percent from 0 to 100; it keeps the level while muted.
  pub volume: u8,
  pub muted: bool,
  pub shuffle: bool,
  pub repeat: RepeatMode,
  /// Whether songs fade in and out as they start, stop, pause and resume.
  pub fades: bool,
  /// Seconds the end of a song and the start of the next play over each other; zero is off.
  pub crossfade: u8,
  /// Whether Discord shows the playing song on the user's profile.
  pub discord_status: bool,
}

impl PlayerState {
  /// The song the player has loaded or would play next.
  pub fn current_track(&self) -> Option<&Track> {
    let index = usize::try_from(self.index?).ok()?;
    self.queue.get(index).map(|item| &item.track)
  }
}

/// How the window behaves: whether closing it hides it to the tray, and whether a launch by Windows at sign-in stays
/// in the tray without showing it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WindowSettings {
  pub close_to_tray: bool,
  pub start_hidden: bool,
}

impl Default for WindowSettings {
  fn default() -> Self {
    Self {
      close_to_tray: true,
      start_hidden: false,
    }
  }
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SongAudio {
  #[serde(skip)]
  pub stream_id: Option<String>,
  pub album: Option<String>,
  pub format: AudioFormat,
  pub bitrate: Option<u32>,
  pub size_bytes: Option<u32>,
}

/// What a pasted link resolves to, with tags guessed for the user to correct.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DownloadPreview {
  pub service: Service,
  /// The video the audio comes from; for Spotify links, the best match on YouTube Music.
  pub video_url: String,
  pub cover_url: Option<String>,
  pub duration_ms: u32,
  pub title: String,
  pub artists: Vec<String>,
  pub album: Option<String>,
  pub year: Option<u16>,
  pub audio: SongAudio,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistPreview {
  pub title: String,
  pub cover_url: Option<String>,
  pub songs: Vec<PlaylistSong>,
  pub skipped: u32,
  pub limit: Option<u32>,
  pub total: Option<u32>,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistSong {
  pub url: String,
  pub title: String,
  pub artists: Vec<String>,
  pub album: Option<String>,
  pub duration_ms: Option<u32>,
  pub cover_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FoundPlaylist {
  pub url: String,
  pub title: String,
  pub author: Option<String>,
  pub cover_url: Option<String>,
  pub track_count: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpotifyProfile {
  pub name: String,
  pub image_url: Option<String>,
  pub playlist_count: u32,
  pub playlists: Vec<FoundPlaylist>,
}

/// A song found by its name to download, either a release on YouTube Music or an uploaded video.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FoundSong {
  #[serde(skip_serializing_if = "Option::is_none")]
  pub bitrate: Option<u32>,
  /// The page the audio is streamed and downloaded from.
  pub video_url: String,
  pub title: String,
  /// The credited artists in order, the main one first; empty for an upload that names none.
  pub artists: Vec<String>,
  pub album: Option<String>,
  pub duration_ms: Option<u32>,
  pub cover: Option<FoundCover>,
}

/// What a search by name found: released songs first, then uploaded videos, each best first.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SongFinds {
  pub songs: Vec<FoundSong>,
  pub videos: Vec<FoundSong>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SongSearchContinuation {
  Query { token: String },
  Body { token: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, Type)]
pub struct SongSearchCursor {
  pub songs: Option<SongSearchContinuation>,
  pub videos: Option<SongSearchContinuation>,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct SongSearchPage {
  pub total: Option<u32>,
  pub songs: Vec<FoundSong>,
  pub next: Option<SongSearchCursor>,
}

/// How a download folder relates to the library.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FolderCheck {
  /// Inside the library folder `library`.
  InLibrary { path: String, library: String },
  /// Outside the library; it is added on download.
  WillBeAdded { path: String },
  /// It contains the library folder `existing`, so it cannot be added.
  Overlaps { path: String, existing: String },
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum DownloadStage {
  Queued,
  /// `total_bytes` is the size of the file being received, unknown until the site tells it.
  Downloading {
    percent: u8,
    total_bytes: Option<u32>,
  },
  Converting,
  Tagging,
  Done {
    track_id: TrackId,
  },
  Failed {
    error: AppError,
  },
}

/// Where the artwork of a download comes from: the site's own image, or a file the user picked instead.
#[derive(Debug, Clone, Serialize, serde::Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CoverSource {
  Web {
    url: String,
  },
  /// A square copy the user picked, stored by `import_cover`.
  File {
    path: String,
  },
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DownloadView {
  pub id: DownloadId,
  /// The page the song is downloaded from, by which a search result finds its download.
  pub video_url: String,
  pub title: String,
  pub artist: String,
  pub artists: Vec<String>,
  pub album: Option<String>,
  pub album_artists: Vec<String>,
  pub year: Option<u16>,
  pub duration_ms: Option<u32>,
  pub playlist_ids: Vec<PlaylistId>,
  pub cover: Option<CoverSource>,
  pub folder: String,
  pub stage: DownloadStage,
}

/// The command line tools installed by Aio, by name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Tool {
  YtDlp,
  Ffmpeg,
  Deno,
  Qwen,
  QwenAligner,
}

pub const DOWNLOAD_TOOLS: [Tool; 3] = [Tool::YtDlp, Tool::Ffmpeg, Tool::Deno];

/// Installed version of each tool, missing ones as null.
#[derive(Debug, Clone, Default, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ToolVersions {
  pub yt_dlp: Option<String>,
  pub ffmpeg: Option<String>,
  pub deno: Option<String>,
  pub qwen: Option<String>,
  pub qwen_aligner: Option<String>,
}

impl ToolVersions {
  pub fn complete(&self) -> bool {
    DOWNLOAD_TOOLS.into_iter().all(|tool| self.version(tool).is_some())
  }

  pub fn version(&self, tool: Tool) -> Option<&str> {
    match tool {
      Tool::YtDlp => self.yt_dlp.as_deref(),
      Tool::Ffmpeg => self.ffmpeg.as_deref(),
      Tool::Deno => self.deno.as_deref(),
      Tool::Qwen => self.qwen.as_deref(),
      Tool::QwenAligner => self.qwen_aligner.as_deref(),
    }
  }
}

/// Whether the tool's files are being downloaded or put into place.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ToolInstallPhase {
  Downloading,
  Installing,
}

/// A tool being prepared; `total_bytes` is null when the server does not say.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ToolInstall {
  pub tool: Tool,
  pub phase: ToolInstallPhase,
  #[specta(type = f64)]
  pub done_bytes: u64,
  #[specta(type = Option<f64>)]
  pub total_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ToolUpdate {
  pub tool: Tool,
  pub install: Option<ToolInstall>,
  pub previous_version: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TranscriptionMode {
  Plain,
  Lines,
  Words,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TranscriptionStage {
  Installing { install: Option<ToolInstall> },
  Preparing,
  Recognizing { percent: u8 },
  Cancelling,
  Cancelled,
  Done { text: String },
  Failed { message: String },
}

#[derive(Debug, Serialize, Type)]
pub struct TranscriptionView {
  pub mode: TranscriptionMode,
  pub stage: TranscriptionStage,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionTask {
  pub track_id: TrackId,
  pub stage: TranscriptionTaskStage,
}

#[derive(Debug, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TranscriptionTaskStage {
  Installing,
  Preparing,
  Recognizing { percent: u8 },
  Cancelling,
  Done,
  Failed { message: String },
}

#[derive(Debug, Clone, Default, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ToolsView {
  pub versions: ToolVersions,
  pub transcription_enabled: bool,
  pub installing: Option<ToolInstall>,
  pub transcription_installs: Vec<ToolInstall>,
  pub cancelling_download_tools: bool,
  pub cancelling_transcription_tools: Vec<Tool>,
  pub updating: bool,
  pub updates: Vec<ToolUpdate>,
  /// Unix seconds of the last update check.
  pub checked_at: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DownloadSettingsView {
  /// The folder downloads go to unless the download picks another one.
  pub folder: String,
}

/// Where shown lyrics came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LyricsOrigin {
  /// The song file had them before Aio looked.
  File,
  Lrclib {
    id: u32,
  },
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LyricWord {
  pub start_ms: u32,
  pub text: String,
}

/// One sung line; `words` is empty unless every word is timed, and `text` is empty for an instrumental gap.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
  pub start_ms: u32,
  pub text: String,
  pub words: Vec<LyricWord>,
}

/// The lyrics panel's content for one song.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LyricsView {
  Synced {
    lines: Vec<LyricLine>,
    /// The LRC text the lines were read from, as it is copied or saved.
    text: String,
    origin: LyricsOrigin,
  },
  Plain {
    text: String,
    origin: LyricsOrigin,
  },
  Instrumental,
  Missing,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LyricsMatch {
  pub id: u32,
  pub title: String,
  pub artist: String,
  pub duration_ms: Option<u32>,
  pub text: String,
}

/// Words available locally for a song, with timing and LRC headers removed.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SearchLyrics {
  pub track_id: TrackId,
  pub text: String,
}

/// An online music database the tag search asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TagSource {
  /// AcoustID, which recognises the recording by its sound and names it as MusicBrainz does.
  AcoustId,
  MusicBrainz,
  /// The iTunes store of Russia, whose names keep their own script.
  ItunesRu,
  /// The iTunes store of the United States, whose names are mostly in Latin letters.
  ItunesUs,
  Deezer,
  /// Bandcamp, where artists and small labels sell their own music.
  Bandcamp,
  /// YouTube Music, whose songs are releases and whose videos are uploads.
  YoutubeMusic,
}

/// A cover a database has for a found song, as a small picture to show and a large one to keep.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FoundCover {
  pub thumb: String,
  pub full: String,
}

/// The tags one database gives a song; whatever it does not know is missing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TagMatch {
  pub source: TagSource,
  pub title: String,
  /// The credited artists in order, the main one first.
  pub artists: Vec<String>,
  pub composers: Vec<String>,
  pub lyricists: Vec<String>,
  pub album: Option<String>,
  pub year: Option<u16>,
  pub track_no: Option<u32>,
  pub disc_no: Option<u32>,
  pub genre: Option<String>,
  /// The length of the found recording, when the database tells it.
  pub duration_ms: Option<u32>,
  pub cover: Option<FoundCover>,
}

/// What an online search for a song's tags found, best first, and the databases that could not be asked.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TagSearch {
  pub matches: Vec<TagMatch>,
  pub failed: Vec<TagSource>,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SongLyrics {
  pub id3_lyrics: bool,
  pub versions: Vec<LyricVersion>,
  pub views: Vec<LyricsView>,
  pub fallback: Option<LyricsView>,
}
