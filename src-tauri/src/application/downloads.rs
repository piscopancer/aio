use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::error::{AppError, AppResult};
use super::library::LibraryService;
use super::playlists::PlaylistService;
use super::ports::{
  AudioPreview, DownloadOutcome, DownloadStore, DownloadTools, FetchJob, FetchProgress, LibraryQueries, MediaSource,
  Notifier, SavedDownload, SongFinder, SongSource, SpotifyTrack,
};
use super::views::*;
use crate::domain::artists::Artists;
use crate::domain::download::{
  AudioFormat, AudioQuality, Candidate, DownloadError, Service, PlaylistLink, SongLink, SpotifyProfileLink, closest_match, guess_tags,
  unique_file_name,
};
use crate::domain::ids::{DownloadId, PlaylistId, TrackId};
use crate::domain::playlist::PlaylistName;
use crate::domain::tags::SongTags;

/// How long a check for newer download tools counts as fresh.
const UPDATE_EVERY_SECS: i64 = 24 * 60 * 60;

/// What the user confirmed in the download dialog.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRequest {
  pub video_url: String,
  pub cover: Option<CoverSource>,
  pub title: String,
  pub artists: Vec<String>,
  pub album: Option<String>,
  pub duration_ms: Option<u32>,
  pub year: Option<u16>,
  #[serde(default)]
  #[specta(skip)]
  pub quality: AudioQuality,
  /// A folder for this download only; null uses the folder from the settings.
  pub folder: Option<String>,
  pub playlist_ids: Vec<PlaylistId>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub reuse_library_track: Option<TrackId>,
}

#[derive(Default)]
struct DownloadToolSetup {
  cancelled: AtomicBool,
  result: OnceLock<AppResult<()>>,
}

/// Fetching songs from streaming sites into the library: the tools, previews and the running downloads.
pub struct DownloadService {
  media: Arc<dyn MediaSource>,
  finder: Arc<dyn SongFinder>,
  sources: Vec<Arc<dyn SongSource>>,
  tools: Arc<dyn DownloadTools>,
  /// The download settings and the kept list.
  store: Arc<dyn DownloadStore>,
  library: Arc<LibraryService>,
  queries: Arc<dyn LibraryQueries>,
  playlists: Arc<PlaylistService>,
  notifier: Arc<dyn Notifier>,
  /// The system Music folder, the default target.
  music_dir: PathBuf,
  downloads: Mutex<Vec<DownloadView>>,
  /// The cancel flag of each download still running.
  cancels: Mutex<HashMap<DownloadId, Arc<AtomicBool>>>,
  /// Target names held by jobs that have not yet written their output file.
  reserved_targets: Mutex<HashSet<PathBuf>>,
  tools_view: Mutex<ToolsView>,
  download_tool_setup: Mutex<Option<Arc<DownloadToolSetup>>>,
  download_tool_update: Mutex<Option<Arc<OnceLock<AppResult<()>>>>>,
  transcription_setups: Mutex<HashMap<Tool, Arc<DownloadToolSetup>>>,
  /// Held while tools are installed or updated, so two dialogs never fetch the same tool at once.
  tools_busy: Mutex<()>,
}

impl DownloadService {
  pub fn new(
    media: Arc<dyn MediaSource>,
    finder: Arc<dyn SongFinder>,
    sources: Vec<Arc<dyn SongSource>>,
    tools: Arc<dyn DownloadTools>,
    store: Arc<dyn DownloadStore>,
    library: Arc<LibraryService>,
    queries: Arc<dyn LibraryQueries>,
    playlists: Arc<PlaylistService>,
    notifier: Arc<dyn Notifier>,
    music_dir: PathBuf,
  ) -> Self {
    Self {
      media,
      finder,
      sources,
      tools,
      store,
      library,
      queries,
      playlists,
      notifier,
      music_dir,
      downloads: Mutex::new(Vec::new()),
      cancels: Mutex::new(HashMap::new()),
      reserved_targets: Mutex::new(HashSet::new()),
      tools_view: Mutex::new(ToolsView::default()),
      download_tool_setup: Mutex::new(None),
      download_tool_update: Mutex::new(None),
      transcription_setups: Mutex::new(HashMap::new()),
      tools_busy: Mutex::new(()),
    }
  }

  pub fn disabled_sources(&self) -> AppResult<Vec<Service>> {
    Ok(Service::disabled_sources(&self.store.disabled_sources()?))
  }

  pub fn set_disabled_sources(&self, sources: &[Service]) -> AppResult<Vec<Service>> {
    let disabled = Service::disabled_sources(sources);
    self.store.save_disabled_sources(&disabled)?;
    Ok(disabled)
  }

  pub fn settings(&self) -> DownloadSettingsView {
    DownloadSettingsView {
      folder: self.default_folder().to_string_lossy().into_owned(),
    }
  }

  /// Saves the folder downloads go to; null goes back to the system Music folder.
  pub fn set_folder(&self, folder: Option<String>) -> AppResult<DownloadSettingsView> {
    let mut settings = self.store.download_settings();
    settings.folder = folder.filter(|f| !f.trim().is_empty());
    self.store.save_download_settings(&settings)?;
    Ok(self.settings())
  }

  fn default_folder(&self) -> PathBuf {
    self
      .store
      .download_settings()
      .folder
      .map_or_else(|| self.music_dir.clone(), PathBuf::from)
  }

  fn target_folder(&self, folder: Option<&str>) -> PathBuf {
    folder.map_or_else(|| self.default_folder(), PathBuf::from)
  }

  pub fn check_folder(&self, folder: Option<String>) -> AppResult<FolderCheck> {
    self.library.check_folder(&self.target_folder(folder.as_deref()))
  }

  pub fn tools(&self) -> ToolsView {
    self.tools_snapshot(&lock(&self.tools_view))
  }

  fn tools_snapshot(&self, view: &ToolsView) -> ToolsView {
    let mut view = view.clone();
    view.transcription_enabled = cfg!(feature = "transcription");
    view.versions = self.tools.versions();
    view.checked_at = self
      .store
      .download_settings()
      .tools_checked_at
      .and_then(|t| u32::try_from(t).ok());
    view
  }

  fn set_tools(&self, change: impl FnOnce(&mut ToolsView)) {
    let mut view = lock(&self.tools_view);
    change(&mut view);
    self.notifier.tools_changed(&self.tools_snapshot(&view));
  }

  /// Installs missing tools, then checks for newer versions in the background once a day.
  pub fn prepare(self: &Arc<Self>) -> AppResult<ToolsView> {
    self.install_missing()?;
    let checked = self.store.download_settings().tools_checked_at.unwrap_or(0);
    if now() - checked >= UPDATE_EVERY_SECS {
      let service = self.clone();
      thread::spawn(move || {
        if let Err(error) = service.update_tools() {
          eprintln!("updating download tools failed: {error}");
        }
      });
    }
    Ok(self.tools())
  }

  fn install_missing(&self) -> AppResult<()> {
    if self.tools.versions().complete() {
      return Ok(());
    }
    let setup = lock(&self.download_tool_setup).get_or_insert_with(Default::default).clone();
    setup
      .result
      .get_or_init(|| {
        let _busy = lock(&self.tools_busy);
        let result = self.tools.install_missing(&setup.cancelled, &mut |install| {
          self.set_tools(|view| view.installing = Some(install));
        });
        self.set_tools(|view| {
          view.installing = None;
          view.cancelling_download_tools = false;
        });
        *lock(&self.download_tool_setup) = None;
        if setup.cancelled.load(Ordering::Acquire) {
          return Err(DownloadError::ToolInstallationCancelled.into());
        }
        result
      })
      .clone()
  }

  pub fn cancel_download_tools(&self) {
    let mut view = lock(&self.tools_view);
    if view.cancelling_download_tools || view.installing.is_none() {
      return;
    }
    let setup = lock(&self.download_tool_setup);
    let Some(setup) = setup.as_ref() else {
      return;
    };
    setup.cancelled.store(true, Ordering::Release);
    view.cancelling_download_tools = true;
    self.notifier.tools_changed(&self.tools_snapshot(&view));
  }

  pub fn prepare_transcription_tool(self: &Arc<Self>, tool: Tool, cancelled: &AtomicBool) -> AppResult<()> {
    let setup = {
      let mut setups = lock(&self.transcription_setups);
      let versions = self.tools.versions();
      let ready = match tool {
        Tool::Qwen => versions.qwen.is_some(),
        Tool::QwenAligner => versions.qwen_aligner.is_some(),
        Tool::Ffmpeg => versions.ffmpeg.is_some(),
        _ => return Err(DownloadError::UnsupportedPlatform.into()),
      };
      if cancelled.load(Ordering::Acquire) || ready {
        return Ok(());
      }
      if let Some(setup) = setups.get(&tool) {
        setup.clone()
      } else {
        let setup = Arc::new(DownloadToolSetup::default());
        let service = self.clone();
        let worker_setup = setup.clone();
        thread::Builder::new()
          .spawn(move || {
            // FFmpeg is also installed by song downloads. Model files have independent destinations.
            let _busy = (tool == Tool::Ffmpeg).then(|| lock(&service.tools_busy));
            let result = service.tools.install_transcription(tool, &worker_setup.cancelled, &mut |install| {
              service.set_tools(|view| {
                if let Some(current) = view.transcription_installs.iter_mut().find(|current| current.tool == tool) {
                  *current = install;
                } else {
                  view.transcription_installs.push(install);
                }
              });
            });
            let mut setups = lock(&service.transcription_setups);
            service.set_tools(|view| {
              view.transcription_installs.retain(|install| install.tool != tool);
              view.cancelling_transcription_tools.retain(|&entry| entry != tool);
            });
            let result = if worker_setup.cancelled.load(Ordering::Acquire) {
              Err(DownloadError::ToolInstallationCancelled.into())
            } else {
              result
            };
            let _ = worker_setup.result.set(result);
            setups.remove(&tool);
          })
          .map_err(|error| AppError::Fetch(error.to_string()))?;
        setups.insert(tool, setup.clone());
        setup
      }
    };
    loop {
      if cancelled.load(Ordering::Acquire) {
        return Ok(());
      }
      if let Some(result) = setup.result.get() {
        return result.clone();
      }
      thread::sleep(Duration::from_millis(75));
    }
  }

  pub fn transcription_install(&self, tool: Tool) -> Option<ToolInstall> {
    lock(&self.tools_view).transcription_installs.iter().find(|install| install.tool == tool).cloned()
  }

  pub fn cancel_transcription_install(&self, tool: Tool, cancel_waiting_jobs: impl FnOnce()) {
    let setups = lock(&self.transcription_setups);
    if let Some(setup) = setups.get(&tool)
      && !setup.cancelled.swap(true, Ordering::AcqRel)
    {
      cancel_waiting_jobs();
      self.set_tools(|view| view.cancelling_transcription_tools.push(tool));
    }
  }

  pub fn update_tools(&self) -> AppResult<ToolsView> {
    self.install_missing()?;
    let update = lock(&self.download_tool_update).get_or_insert_with(Default::default).clone();
    update
      .get_or_init(|| {
        let result = self.run_tool_updates();
        *lock(&self.download_tool_update) = None;
        result
      })
      .clone()?;
    Ok(self.tools())
  }

  fn run_tool_updates(&self) -> AppResult<()> {
    let _busy = lock(&self.tools_busy);
    let versions = self.tools.versions();
    self.set_tools(|view| {
      view.updating = true;
      view.updates = DOWNLOAD_TOOLS
        .into_iter()
        .map(|tool| ToolUpdate { tool, install: None, previous_version: versions.version(tool).map(str::to_owned) })
        .collect();
    });
    let errors = thread::scope(|scope| {
      let updates = DOWNLOAD_TOOLS.map(|tool| {
        scope.spawn(move || {
          let result = self.tools.update(tool, &mut |install| {
            self.set_tools(|view| {
              if let Some(update) = view.updates.iter_mut().find(|update| update.tool == tool) {
                update.install = Some(install);
              }
            });
          });
          self.set_tools(|view| view.updates.retain(|update| update.tool != tool));
          result
        })
      });
      updates
        .into_iter()
        .filter_map(|update| match update.join() {
          Ok(result) => result.err().map(|error| error.to_string()),
          Err(_) => Some("A download tool update stopped unexpectedly".into()),
        })
        .collect::<Vec<_>>()
    });
    let result = if errors.is_empty() {
      let mut settings = self.store.download_settings();
      settings.tools_checked_at = Some(now());
      self.store.save_download_settings(&settings)
    } else {
      Err(AppError::Fetch(errors.join("\n")))
    };
    self.set_tools(|view| {
      view.updates.clear();
      view.updating = false;
    });
    result
  }

  /// Resolves a pasted link to the video the audio would come from, with guessed tags and stream properties.
  pub fn preview(&self, link: &str) -> AppResult<DownloadPreview> {
    let song = SongLink::parse(link)?;
    self.install_missing()?;
    let preview = if song.has_audio() {
      let video = self.media.video(&song.url())?;
      let (title, artist, album) = guess_tags(&video.facts);
      DownloadPreview {
        service: song.service(),
        video_url: video.url,
        cover_url: video.thumbnail,
        duration_ms: video.duration_ms,
        title,
        // a video names its artists in one line, which splits like a file's artist tag
        artists: Artists::parse(&artist)
          .map(|artists| artists.names().to_vec())
          .unwrap_or_default(),
        album,
        year: video.year,
        audio: video.audio,
      }
    } else {
      let track = self.media.spotify_track(song.id())?;
      let best = self.spotify_match(&track)?;
      let video = self.media.video(&best.url)?;
      DownloadPreview {
        service: song.service(),
        video_url: video.url,
        cover_url: track.cover.or(video.thumbnail),
        duration_ms: track.duration_ms,
        title: track.title,
        artists: track.artists,
        album: track.album.or(video.facts.album),
        year: track.year.or(video.year),
        audio: video.audio,
      }
    };
    Ok(preview)
  }

  fn spotify_match(&self, track: &SpotifyTrack) -> AppResult<Candidate> {
    let query = format!("{} {}", track.artists.join(" "), track.title);
    Ok(closest_match(self.media.search_songs(&query)?, track.duration_ms)?)
  }

  fn audio_source_url(&self, song: &SongLink) -> AppResult<String> {
    if song.has_audio() {
      return Ok(song.url());
    }
    let track = self.media.spotify_track(song.id())?;
    Ok(self.spotify_match(&track)?.url)
  }

  /// Songs and videos found by a typed name, for the user to pick the one to download.
  pub fn search(&self, query: &str) -> AppResult<SongFinds> {
    self.finder.find_songs(query.trim())
  }

  fn source(&self, service: Service) -> AppResult<&dyn SongSource> {
    let source = if service.is_catalog() { service } else { Service::YouTubeMusic };
    self.sources.iter().find(|item| item.service() == source)
      .map(Arc::as_ref).ok_or_else(|| DownloadError::UnsupportedLink.into())
  }

  pub fn search_song_page(&self, service: Service, query: &str, cursor: Option<SongSearchCursor>) -> AppResult<SongSearchPage> {
    self.source(service)?.search(query.trim(), cursor)
  }

  pub fn song_audio(&self, link: &str) -> AppResult<SongAudio> {
    let song = SongLink::parse(link)?;
    if !song.service().is_catalog() {
      self.install_missing()?;
    }
    self.source(song.service())?.details(&self.audio_source_url(&song)?)
  }

  pub fn search_playlists(&self, query: &str) -> AppResult<Vec<FoundPlaylist>> {
    let query = query.trim();
    if query.is_empty() {
      return Ok(Vec::new());
    }
    let (music, youtube) = thread::scope(|scope| {
      let music = scope.spawn(|| self.finder.find_playlists(query));
      let youtube = self.install_missing().and_then(|_| self.media.search_youtube_playlists(query));
      let music = music.join().unwrap_or_else(|_| Err(AppError::Fetch("YouTube Music search failed".into())));
      (music, youtube)
    });
    let mut playlists = match (music, youtube) {
      (Ok(mut music), Ok(youtube)) => {
        music.extend(youtube);
        music
      }
      (Ok(playlists), Err(_)) | (Err(_), Ok(playlists)) => playlists,
      (Err(error), Err(_)) => return Err(error),
    };
    let counts: HashMap<_, _> = playlists
      .iter()
      .filter_map(|playlist| Some((playlist.url.clone(), playlist.track_count?)))
      .collect();
    let mut seen = HashSet::new();
    playlists.retain(|playlist| seen.insert(playlist.url.clone()));
    for playlist in &mut playlists {
      playlist.track_count = playlist.track_count.or_else(|| counts.get(&playlist.url).copied());
    }
    Ok(playlists)
  }

  pub fn playlist_track_counts(&self, links: &[String]) -> AppResult<HashMap<String, u32>> {
    self.install_missing()?;
    let mut counts = HashMap::new();
    for batch in links.chunks(4) {
      thread::scope(|scope| {
        let jobs: Vec<_> = batch
          .iter()
          .map(|link| {
            scope.spawn(move || {
              let PlaylistLink::YouTube(id) = PlaylistLink::parse(link).ok()? else { return None };
              let count = self.media.youtube_playlist_count(&id).ok().flatten()?;
              Some((link.clone(), count))
            })
          })
          .collect();
        counts.extend(jobs.into_iter().filter_map(|job| job.join().ok().flatten()));
      });
    }
    Ok(counts)
  }

  /// The address the dialog streams a found song from, so it can be heard before it is downloaded.
  pub fn stream(&self, link: &str) -> AppResult<AudioPreview> {
    let song = SongLink::parse(link)?;
    if !song.service().is_catalog() {
      self.install_missing()?;
    }
    self.source(song.service())?.stream(&song, &self.audio_source_url(&song)?)
  }

  pub fn downloads(&self) -> Vec<DownloadView> {
    lock(&self.downloads).clone()
  }

  pub fn preview_playlist(&self, link: &str) -> AppResult<PlaylistPreview> {
    match PlaylistLink::parse(link)? {
      PlaylistLink::YouTube(id) => {
        self.install_missing()?;
        self.media.youtube_playlist(&id)
      }
      PlaylistLink::Spotify(id) => self.media.spotify_playlist(&id),
    }
  }

  pub fn preview_spotify_profile(&self, link: &str) -> AppResult<SpotifyProfile> {
    self.media.spotify_profile(SpotifyProfileLink::parse(link)?.id())
  }

  /// Queues a playlist as individual saved jobs, in the order they will be added to the local playlist.
  pub fn start_playlist(
    self: &Arc<Self>,
    preview: PlaylistPreview,
    folder: Option<String>,
    destination: Option<PlaylistId>,
    save_playlist: Option<bool>,
  ) -> AppResult<u32> {
    if preview.songs.is_empty() {
      return Err(AppError::Fetch("This playlist has no available songs".into()));
    }
    let target = self.checked_target(folder.as_deref())?;
    let (library, completed) = if save_playlist == Some(true) {
      (self.queries.tracks()?, self.downloads())
    } else {
      (Vec::new(), Vec::new())
    };
    let mut requests = Vec::with_capacity(preview.songs.len());
    let mut validated = Vec::with_capacity(preview.songs.len());
    for song in preview.songs {
      let source = SongLink::parse(&song.url)?;
      let reuse_library_track = existing_playlist_track(&song, &source, &library, &completed);
      let request = DownloadRequest {
        video_url: source.url(),
        title: song.title,
        artists: song.artists,
        album: song.album,
        duration_ms: song.duration_ms,
        cover: None,
        year: None,
        quality: AudioQuality::Original,
        folder: folder.clone(),
        playlist_ids: Vec::new(),
        reuse_library_track,
      };
      validated.push((source, tags_of(&request)?));
      requests.push(request);
    }
    let created = save_playlist != Some(false) && destination.is_none();
    let playlist = match (save_playlist, destination) {
      (Some(false), _) => None,
      (_, Some(id)) => Some(id),
      (_, None) => {
        let name: String = preview
          .title
          .trim()
          .chars()
          .take(PlaylistName::MAX_CHARS as usize)
          .collect();
        Some(
          self.playlists
            .create(if name.is_empty() { "Imported playlist" } else { &name }, None)?,
        )
      }
    };
    if let Some(playlist) = playlist {
      for request in &mut requests {
        request.playlist_ids.push(playlist);
      }
    }
    let ids = match self.store.add_downloads(&requests, &target) {
      Ok(ids) => ids,
      Err(error) => {
        if created
          && let Some(playlist) = playlist
          && let Err(cleanup) = self.playlists.delete(playlist)
        {
          eprintln!("cannot remove the empty playlist after queuing failed: {cleanup}");
        }
        return Err(error);
      }
    };
    let count = u32::try_from(requests.iter().filter(|request| request.reuse_library_track.is_none()).count())
      .unwrap_or(u32::MAX);
    let jobs: Vec<_> = ids
      .into_iter()
      .zip(requests)
      .zip(validated)
      .map(|((id, request), (source, tags))| Job {
        id,
        source,
        tags,
        request,
        folder: target.clone(),
        file_name: None,
      })
      .collect();
    self.launch(jobs);
    if created {
      self.notifier.library_changed();
    }
    Ok(count)
  }

  fn checked_target(&self, folder: Option<&str>) -> AppResult<PathBuf> {
    let target = self.target_folder(folder);
    if let FolderCheck::Overlaps { existing, .. } = self.library.check_folder(&target)? {
      return Err(crate::domain::library::LibraryError::Overlaps { existing }.into());
    }
    Ok(target)
  }

  /// Validates the request and runs the download on its own thread; progress arrives as events.
  pub fn start(self: &Arc<Self>, mut request: DownloadRequest) -> AppResult<DownloadId> {
    request.quality = AudioQuality::Original;
    request.reuse_library_track = None;
    let song = SongLink::parse(&request.video_url)?;
    let tags = tags_of(&request)?;
    let folder = self.checked_target(request.folder.as_deref())?;
    let id = self.store.add_download(&request, &folder)?;
    self.launch(vec![Job {
      id,
      source: song,
      tags,
      request,
      folder,
      file_name: None,
    }]);
    Ok(id)
  }

  /// Brings back the list of the last session and resumes the downloads quitting cut short; yt-dlp carries on from the partial file each of them left.
  pub fn resume(self: &Arc<Self>) {
    let saved = self.store.saved_downloads().unwrap_or_else(|error| {
      eprintln!("cannot read the saved downloads: {error}");
      Vec::new()
    });
    let mut jobs = Vec::new();
    for SavedDownload {
      id,
      request,
      folder,
      file_name,
      outcome,
    } in saved
    {
      let (Ok(tags), Ok(song)) = (tags_of(&request), SongLink::parse(&request.video_url)) else {
        continue;
      };
      let stage = match outcome {
        Some(DownloadOutcome::Done(track_id)) => DownloadStage::Done { track_id },
        Some(DownloadOutcome::Failed(error)) => DownloadStage::Failed {
          error: AppError::from_download_failure(error),
        },
        None => DownloadStage::Queued,
      };
      let running = matches!(stage, DownloadStage::Queued);
      if running {
        jobs.push(Job {
          id,
          source: song,
          tags,
          request,
          folder,
          file_name,
        });
      } else {
        self.update(|downloads| downloads.push(view(id, &tags, &request, &folder, stage)));
      }
    }
    self.launch(jobs);
  }

  /// Runs a single download or a playlist's consecutive jobs off the UI thread.
  fn launch(self: &Arc<Self>, jobs: Vec<Job>) {
    if jobs.is_empty() {
      return;
    }
    let jobs: Vec<_> = {
      let mut cancels = lock(&self.cancels);
      jobs
        .into_iter()
        .map(|job| {
          let cancelled = Arc::new(AtomicBool::new(false));
          cancels.insert(job.id, cancelled.clone());
          (job, cancelled)
        })
        .collect()
    };
    self.update(|downloads| {
      downloads.extend(
        jobs
          .iter()
          .map(|(job, _)| view(job.id, &job.tags, &job.request, &job.folder, DownloadStage::Queued)),
      );
      downloads.sort_by_key(|download| download.id.0);
    });
    let service = self.clone();
    thread::spawn(move || {
      let mut tools_cancelled = false;
      for (job, cancelled) in jobs {
        service.run_kept(job, &cancelled, &mut tools_cancelled);
      }
    });
  }

  fn run_kept(&self, job: Job, cancelled: &AtomicBool, tools_cancelled: &mut bool) {
    let id = job.id;
    if !cancelled.load(Ordering::Relaxed) {
      let result = if *tools_cancelled {
        Err(DownloadError::ToolInstallationCancelled.into())
      } else {
        self.run(job, cancelled)
      };
      *tools_cancelled = matches!(&result, Err(AppError::Download(DownloadError::ToolInstallationCancelled)));
      // a cancelled download has already left the list
      if !cancelled.load(Ordering::Relaxed) {
        let outcome = match &result {
          Ok(track_id) => DownloadOutcome::Done(*track_id),
          Err(error) => DownloadOutcome::Failed(error.to_string()),
        };
        if let Err(error) = self.store.end_download(id, &outcome) {
          eprintln!("cannot save how download {} ended: {error}", id.0);
        }
        self.set_stage(
          id,
          match result {
            Ok(track_id) => DownloadStage::Done { track_id },
            Err(error) => DownloadStage::Failed { error },
          },
        );
      }
    }
    lock(&self.cancels).remove(&id);
  }

  /// Stops a running download, removes what it wrote so far and takes it off the list.
  pub fn cancel(&self, id: DownloadId) {
    {
      let mut cancels = lock(&self.cancels);
      let Some(cancelled) = cancels.remove(&id) else {
        return;
      };
      cancelled.store(true, Ordering::Relaxed);
    }
    self.update(|downloads| downloads.retain(|d| d.id != id));
    self.forget(id);
  }

  /// Claims the job for library import before it can be cancelled.
  fn begin_import(&self, id: DownloadId) -> AppResult<()> {
    lock(&self.cancels)
      .remove(&id)
      .map(|_| ())
      .ok_or_else(|| AppError::Fetch("the download was cancelled".into()))
  }

  /// Removes a finished or failed download from the list.
  pub fn dismiss(&self, id: DownloadId) {
    let mut removed = false;
    self.update(|downloads| {
      let before = downloads.len();
      downloads.retain(|d| d.id != id || matches!(d.stage, DownloadStage::Queued | DownloadStage::Downloading { .. }));
      removed = downloads.len() < before;
    });
    if removed {
      self.forget(id);
    }
  }

  /// Clears finished and failed songs from download history.
  pub fn clear_finished(&self) {
    let mut removed = Vec::new();
    self.update(|downloads| {
      downloads.retain(|download| {
        let finished = matches!(download.stage, DownloadStage::Done { .. } | DownloadStage::Failed { .. });
        if finished {
          removed.push(download.id);
        }
        !finished
      });
    });
    for id in removed {
      self.forget(id);
    }
  }

  fn forget(&self, id: DownloadId) {
    if let Err(error) = self.store.remove_download(id) {
      eprintln!("cannot remove download {} from the saved list: {error}", id.0);
    }
  }

  fn run(&self, job: Job, cancelled: &AtomicBool) -> AppResult<TrackId> {
    let Job {
      id,
      source,
      tags,
      request,
      folder,
      file_name,
    } = job;
    if let Some(track) = request.reuse_library_track
      && !request.playlist_ids.is_empty()
      && self.queries.tracks_by_ids(&[track])?.iter().any(|track| Path::new(&track.path).is_file())
    {
      self.begin_import(id)?;
      for playlist in &request.playlist_ids {
        self.playlists.add_tracks(*playlist, &[track])?;
      }
      self.notifier.library_changed();
      return Ok(track);
    }
    let catalog = source.service().is_catalog();
    if !catalog {
      self.install_missing()?;
    }
    if cancelled.load(Ordering::Relaxed) {
      return Err(AppError::Fetch("the download was cancelled".into()));
    }
    std::fs::create_dir_all(&folder)
      .map_err(|e| AppError::Fetch(format!("cannot create {}: {e}", folder.display())))?;
    let url = OnceLock::new();
    let resolve_url = || url.get_or_init(|| self.audio_source_url(&source)).clone();
    let cached = !catalog && self.media.cached_m4a(&source);
    let audio = if catalog || cached || request.quality != AudioQuality::Original {
      None
    } else {
      Some(self.source(source.service())?.details(&resolve_url()?)?)
    };
    let fallback = if cached && request.quality == AudioQuality::Original { AudioFormat::M4a } else { AudioFormat::Mp3 };
    let extension = audio.as_ref().map_or(fallback, |audio| audio.format).extension();
    let saved = file_name.as_deref().filter(|name| Path::new(name).extension().is_some_and(|ext| ext == extension));
    let reservation = self.reserve_target(id, &folder, &tags, extension, saved);
    let target = &reservation.path;
    let job = FetchJob {
      source: &source,
      tags: &tags,
      cover: request.cover.as_ref(),
      resolve_url: &resolve_url,
      quality: request.quality,
      stream_id: audio.as_ref().and_then(|audio| audio.stream_id.as_deref()),
      target,
      cancelled,
    };
    if let Err(first) = self.fetch(id, &job) {
      if catalog
        || cancelled.load(Ordering::Relaxed)
        || url.get().is_some_and(Result::is_err)
        || matches!(&first, AppError::YoutubeDownloadBlocked(_))
      {
        return Err(first);
      }
      // an outdated extractor is the usual reason; update it and try once more
      eprintln!("download failed, updating yt-dlp and retrying: {first}");
      if self.update_tools().is_err() {
        return Err(first);
      }
      self.fetch(id, &job)?;
    }
    if cancelled.load(Ordering::Relaxed) {
      let _ = std::fs::remove_file(target);
      return Err(AppError::Fetch("the download was cancelled".into()));
    }
    // Catalog sources tag their temporary MP3 before making it visible to the folder monitor.
    let written = if catalog {
      Ok(())
    } else {
      self.set_stage(id, DownloadStage::Tagging);
      self.media.write_tags(target, job.tags, job.cover)
    };
    if let Err(error) = self.begin_import(id) {
      let _ = std::fs::remove_file(target);
      return Err(error);
    }
    written?;
    let library_folder = self.library.ensure_folder(&folder)?;
    let track = self.library.index_file(&library_folder, target)?;
    for playlist in &request.playlist_ids {
      self.playlists.add_tracks(*playlist, &[track])?;
    }
    self.notifier.library_changed();
    Ok(track)
  }

  fn reserve_target(
    &self,
    id: DownloadId,
    folder: &Path,
    tags: &SongTags,
    extension: &str,
    saved: Option<&str>,
  ) -> TargetReservation<'_> {
    let mut reserved = lock(&self.reserved_targets);
    let name = match saved {
      Some(name) if !reserved.contains(&folder.join(name)) => name.to_owned(),
      _ => unique_file_name(&tags.file_stem(), extension, |name| {
        let target = folder.join(name);
        target.exists() || reserved.contains(&target)
      }),
    };
    let path = folder.join(&name);
    reserved.insert(path.clone());
    if saved != Some(name.as_str())
      && let Err(error) = self.store.set_download_file(id, &name)
    {
      eprintln!("cannot save the file name of download {}: {error}", id.0);
    }
    TargetReservation {
      path,
      reserved: &self.reserved_targets,
    }
  }

  fn fetch(&self, id: DownloadId, job: &FetchJob<'_>) -> AppResult<()> {
    // whole percents, so a download sends about a hundred updates at most
    let mut reported = None;
    self.source(job.source.service())?.download(job, &mut |progress| match progress {
      FetchProgress::Downloading { fraction, total_bytes } => {
        let percent = (fraction * 100.0).round().clamp(0.0, 100.0) as u8;
        if Some(percent) != reported {
          reported = Some(percent);
          self.set_stage(
            id,
            DownloadStage::Downloading {
              percent,
              total_bytes: Some(total_bytes),
            },
          );
        }
      }
      FetchProgress::Converting => self.set_stage(id, DownloadStage::Converting),
      FetchProgress::Tagging => self.set_stage(id, DownloadStage::Tagging),
    })
  }

  fn set_stage(&self, id: DownloadId, stage: DownloadStage) {
    self.update(|downloads| {
      if let Some(download) = downloads.iter_mut().find(|d| d.id == id) {
        download.stage = stage;
      }
    });
  }

  fn update(&self, change: impl FnOnce(&mut Vec<DownloadView>)) {
    let mut downloads = lock(&self.downloads);
    change(&mut downloads);
    self.notifier.downloads_changed(&downloads);
  }
}

/// One run of a kept download.
struct Job {
  id: DownloadId,
  source: SongLink,
  tags: SongTags,
  request: DownloadRequest,
  folder: PathBuf,
  /// The file an earlier run picked, so this one resumes into it.
  file_name: Option<String>,
}

struct TargetReservation<'a> {
  path: PathBuf,
  reserved: &'a Mutex<HashSet<PathBuf>>,
}

impl Drop for TargetReservation<'_> {
  fn drop(&mut self) {
    lock(self.reserved).remove(&self.path);
  }
}

/// Prefer a known source; when it is unavailable, reuse a file only on an unambiguous metadata match.
fn existing_playlist_track(
  song: &PlaylistSong,
  source: &SongLink,
  library: &[Track],
  completed: &[DownloadView],
) -> Option<TrackId> {
  if library.is_empty() {
    return None;
  }
  let matches_text = |a: &str, b: &str| a.trim().to_lowercase() == b.trim().to_lowercase();
  let available = |track: &Track| track.presence == Presence::Present && Path::new(&track.path).is_file();
  for download in completed {
    if let DownloadStage::Done { track_id } = &download.stage
      && SongLink::parse(&download.video_url)
        .is_ok_and(|link| link.has_audio() == source.has_audio() && link.id() == source.id())
      && library.iter().any(|track| track.id == *track_id && available(track))
    {
      return Some(*track_id);
    }
  }
  let mut matches = library.iter().filter(|track| {
    !song.artists.is_empty()
      && matches_text(&track.title, &song.title)
      && track.artists.len() == song.artists.len()
      && track.artists.iter().zip(&song.artists).all(|(artist, name)| matches_text(&artist.name, name))
      && song
        .album
        .as_deref()
        .is_none_or(|album| track.album.as_deref().is_some_and(|name| matches_text(name, album)))
      && available(track)
  });
  let track = matches.next()?;
  matches.next().is_none().then_some(track.id)
}

/// The tags a new song gets from the request.
fn tags_of(request: &DownloadRequest) -> AppResult<SongTags> {
  Ok(SongTags::new(
    &request.title,
    Artists::new(&request.artists).ok(),
    request.album.as_deref(),
    request.year,
  )?)
}

/// The row of the list a download shows.
fn view(
  id: DownloadId,
  tags: &SongTags,
  request: &DownloadRequest,
  folder: &Path,
  stage: DownloadStage,
) -> DownloadView {
  DownloadView {
    id,
    video_url: request.video_url.clone(),
    // a new song always has a title, `SongTags::new` sees to it
    title: tags.title().unwrap_or_default().to_owned(),
    artist: tags.artists().map(Artists::credit).unwrap_or_default(),
    artists: tags.artists().map(|artists| artists.names().to_vec()).unwrap_or_default(),
    album: tags.album().map(str::to_owned),
    album_artists: tags.album_owners().to_vec(),
    year: tags.year(),
    duration_ms: request.duration_ms.filter(|&duration| duration > 0),
    playlist_ids: request.playlist_ids.clone(),
    cover: request.cover.clone(),
    folder: folder.to_string_lossy().into_owned(),
    stage,
  }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  // a panicked download thread leaves plain data behind, which is still usable
  mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Unix seconds now.
pub fn now() -> i64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
}
