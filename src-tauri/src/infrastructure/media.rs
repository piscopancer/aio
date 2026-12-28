//! Streaming sites read through yt-dlp and plain HTTP, and the tags written into downloaded files with lofty.

use std::collections::HashSet;
use std::io::{self, BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::Duration;

use lofty::config::WriteOptions;
use lofty::file::AudioFile as _;
use lofty::picture::{MimeType, Picture, PictureType};
use serde_json::Value;

use super::covers::square_jpeg;
use super::files::{main_tag, set_song_tags};
use super::preview_audio::PreviewAudioCache;
use super::spotify::SpotifyCatalog;
use super::tools::{ToolKit, command, fetch_error, kill_tree, last_error};
use crate::application::error::{AppError, AppResult};
use crate::application::ports::{AudioPreview, FetchJob, FetchProgress, MediaSource, SpotifyTrack, VideoInfo};
use crate::application::views::{CoverSource, FoundPlaylist, PlaylistPreview, PlaylistSong, SongAudio, SpotifyProfile};
use crate::domain::artists::Artists;
use crate::domain::download::{
  AudioFormat, AudioQuality, Candidate, DownloadError, PlaylistLink, SongLink, VideoFacts, guess_tags, year_of,
};
use crate::domain::tags::SongTags;

/// How many search results are compared by length when matching a Spotify track.
const SEARCH_RESULTS: u32 = 5;
/// Spotify's public playlist embed exposes at most the first hundred entries.
const SPOTIFY_EMBED_LIMIT: u32 = 100;
/// Marks the progress lines Aio asks yt-dlp for, among everything else it prints.
const PROGRESS_MARK: &str = "aio-progress";
const ORIGINAL_AUDIO_FORMAT: &str = "bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]";
/// Some sites send a stripped page to clients that do not look like a browser.
pub(super) const BROWSER_AGENT: &str =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

pub struct YtDlpMedia {
  tools: Arc<ToolKit>,
  http: ureq::Agent,
  spotify: SpotifyCatalog,
  previews: Arc<PreviewAudioCache>,
}

impl YtDlpMedia {
  pub fn new(tools: Arc<ToolKit>, previews: Arc<PreviewAudioCache>) -> Self {
    let http = ureq::Agent::config_builder().user_agent(BROWSER_AGENT).build().into();
    Self { tools, http, spotify: SpotifyCatalog::new(), previews }
  }

  fn audio_address(&self, url: &str, format: &str) -> AppResult<String> {
    let output = self.output(&["--format-sort-force", "-S", "abr", "--format", format, "--get-url", url])?;
    String::from_utf8_lossy(&output)
      .lines()
      .next()
      .map(str::to_owned)
      .ok_or_else(|| fetch_error("yt-dlp gave no audio address"))
  }

  fn open_preview_body(&self, url: &str, offset: u64) -> io::Result<(u64, impl Read + Send + 'static)> {
    let address = self.audio_address(url, ORIGINAL_AUDIO_FORMAT).map_err(io::Error::other)?;
    let mut request = self.http.get(&address);
    if offset > 0 { request = request.header("Range", format!("bytes={offset}-")); }
    let response = request
      .header("accept-encoding", "identity")
      .config()
      .timeout_global(Some(Duration::from_secs(120)))
      .build()
      .call()
      .map_err(io::Error::other)?;
    let content_type = response
      .headers()
      .get("content-type")
      .and_then(|value| value.to_str().ok())
      .and_then(|value| value.split(';').next());
    if response.status() != (if offset > 0 { 206 } else { 200 }) || !matches!(content_type, Some("audio/mp4" | "audio/x-m4a")) {
      return Err(io::Error::other("the audio source is not an MP4 file"));
    }
    let len: u64 = response
      .headers()
      .get("content-length")
      .and_then(|value| value.to_str().ok()?.parse().ok())
      .ok_or_else(|| io::Error::other("missing audio size"))?;
    Ok((len + offset, response.into_body().into_reader()))
  }

  /// yt-dlp pointed at the fetched ffmpeg and deno, quiet apart from what is asked for.
  fn yt_dlp(&self) -> std::process::Command {
    let mut command = command(&self.tools.yt_dlp());
    command
      .arg("--ffmpeg-location")
      .arg(self.tools.ffmpeg_dir())
      .arg("--js-runtimes")
      .arg(format!("deno:{}", self.tools.deno().display()))
      .args(["--no-warnings", "--no-playlist", "--encoding", "utf-8"]);
    command
  }

  /// What yt-dlp prints for `args`, or the error it ends with.
  fn output(&self, args: &[&str]) -> AppResult<Vec<u8>> {
    let _tools = self.tools.use_media_tools();
    let output = self.yt_dlp().args(args).output().map_err(fetch_error)?;
    if !output.status.success() {
      return Err(AppError::Fetch(last_error(&output.stderr)));
    }
    Ok(output.stdout)
  }

  fn json(&self, args: &[&str]) -> AppResult<Value> {
    serde_json::from_slice(&self.output(args)?).map_err(fetch_error)
  }

  fn get_bytes(http: &ureq::Agent, url: &str) -> AppResult<Vec<u8>> {
    let mut bytes = Vec::new();
    http
      .get(url)
      .call()
      .map_err(fetch_error)?
      .into_body()
      .into_reader()
      .take(20 * 1024 * 1024)
      .read_to_end(&mut bytes)
      .map_err(fetch_error)?;
    Ok(bytes)
  }

  fn spotify_entity(&self, kind: &str, id: &str) -> AppResult<Value> {
    let page = self
      .http
      .get(&format!("https://open.spotify.com/embed/{kind}/{id}"))
      .call()
      .map_err(fetch_error)?
      .into_body()
      .read_to_string()
      .map_err(fetch_error)?;
    let missing = || AppError::Fetch(format!("Spotify did not describe this {kind}"));
    let data = page
      .split_once(r#"<script id="__NEXT_DATA__" type="application/json">"#)
      .and_then(|(_, rest)| rest.split_once("</script>"))
      .map(|(json, _)| json)
      .ok_or_else(missing)?;
    let mut data: Value = serde_json::from_str(data).map_err(fetch_error)?;
    data
      .pointer_mut("/props/pageProps/state/data/entity")
      .map(Value::take)
      .ok_or_else(missing)
  }

  /// The image `cover` points to, cut to a centred square and saved as JPEG, the cover shape the app shows.
  fn square_cover(http: &ureq::Agent, cover: &CoverSource) -> AppResult<Vec<u8>> {
    let bytes = match cover {
      CoverSource::Web { url } => Self::get_bytes(http, url)?,
      CoverSource::File { path } => std::fs::read(path).map_err(fetch_error)?,
    };
    let image = image::load_from_memory(&bytes).map_err(fetch_error)?;
    square_jpeg(&image).map_err(fetch_error)
  }
}

impl MediaSource for YtDlpMedia {
  fn search_youtube_playlists(&self, query: &str) -> AppResult<Vec<FoundPlaylist>> {
    let encoded: String = url::form_urlencoded::byte_serialize(query.as_bytes()).collect();
    let url = format!("https://www.youtube.com/results?search_query={encoded}&sp=EgIQAw%253D%253D");
    let results = self.json(&[
      "--yes-playlist",
      "--flat-playlist",
      "--playlist-items",
      "1:12",
      "--dump-single-json",
      "--skip-download",
      &url,
    ])?;
    Ok(results["entries"]
      .as_array()
      .into_iter()
      .flatten()
      .filter_map(|entry| {
        let PlaylistLink::YouTube(id) = PlaylistLink::parse(entry["url"].as_str()?).ok()? else {
          return None;
        };
        if id.starts_with("RD") {
          return None;
        }
        Some(FoundPlaylist {
          url: format!("https://www.youtube.com/playlist?list={id}"),
          title: entry["title"].as_str()?.to_owned(),
          author: entry["channel"].as_str().or_else(|| entry["uploader"].as_str()).map(str::to_owned),
          track_count: playlist_track_count(entry),
          cover_url: entry["thumbnails"]
            .as_array()
            .and_then(|images| images.last())
            .and_then(|image| image["url"].as_str())
            .map(str::to_owned),
        })
      })
      .collect())
  }

  fn youtube_playlist(&self, id: &str) -> AppResult<PlaylistPreview> {
    let url = format!("https://www.youtube.com/playlist?list={id}");
    let playlist = self.json(&[
      "--yes-playlist",
      "--flat-playlist",
      "--dump-single-json",
      "--skip-download",
      &url,
    ])?;
    playlist_preview(&playlist, "entries", youtube_playlist_song, None)
  }

  fn youtube_playlist_count(&self, id: &str) -> AppResult<Option<u32>> {
    let url = format!("https://www.youtube.com/playlist?list={id}");
    let playlist = self.json(&[
      "--yes-playlist",
      "--flat-playlist",
      "--playlist-items",
      "1",
      "--dump-single-json",
      "--skip-download",
      &url,
    ])?;
    Ok(playlist_track_count(&playlist))
  }

  fn spotify_playlist(&self, id: &str) -> AppResult<PlaylistPreview> {
    let guest = self.spotify.playlist(id);
    if matches!(&guest, Ok(preview) if preview.limit.is_none()) {
      return guest;
    }
    let embed = self.spotify_entity("playlist", id).and_then(|playlist| {
      let mut preview = playlist_preview(&playlist, "trackList", spotify_playlist_song, Some(SPOTIFY_EMBED_LIMIT))?;
      let received = u32::try_from(preview.songs.len()).unwrap_or(u32::MAX).saturating_add(preview.skipped);
      preview.total = guest.as_ref().ok().and_then(|preview| preview.total)
        .or_else(|| preview.limit.and_then(|_| self.spotify.playlist_total(id)));
      if let Some(total) = preview.total {
        preview.limit = (received < total).then_some(received);
      }
      Ok(preview)
    });
    match (guest, embed) {
      (Ok(guest), Ok(embed)) if embed.songs.len() > guest.songs.len() => Ok(embed),
      (Ok(guest), _) => Ok(guest),
      (Err(_), embed) => embed,
    }
  }

  fn spotify_profile(&self, id: &str) -> AppResult<SpotifyProfile> {
    self.spotify.profile(id)
  }

  fn video(&self, url: &str) -> AppResult<VideoInfo> {
    let info = self.json(&["--dump-single-json", "--skip-download", url])?;
    let text = |key: &str| info.get(key).and_then(Value::as_str).map(str::to_owned);
    let best = info["formats"].as_array().into_iter().flatten()
      .filter(|f| f["vcodec"] == "none" && f["has_drm"] != true)
      .filter_map(|f| {
        let format = match f["acodec"].as_str()? {
          "opus" => AudioFormat::Opus,
          codec if codec.starts_with("mp4a") && f["ext"] == "m4a" => AudioFormat::M4a,
          _ => return None,
        };
        let bitrate = f["abr"].as_f64().or_else(|| f["tbr"].as_f64());
        Some((format, bitrate, f["filesize"].as_u64().and_then(|n| n.try_into().ok()), f["format_id"].as_str()))
      })
      .max_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
    let (format, bitrate, size_bytes, stream_id) = best.ok_or_else(|| fetch_error("No supported audio stream"))?;
    Ok(VideoInfo {
      url: text("webpage_url").unwrap_or_else(|| url.to_owned()),
      facts: VideoFacts {
        title: text("title").unwrap_or_default(),
        channel: text("channel").or_else(|| text("uploader")).unwrap_or_default(),
        artist: text("artist").or_else(|| {
          info
            .get("artists")
            .and_then(Value::as_array)
            .map(|all| all.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "))
        }),
        track: text("track"),
        album: text("album"),
      },
      duration_ms: seconds_to_ms(info.get("duration")),
      thumbnail: text("thumbnail"),
      audio: SongAudio {
        stream_id: stream_id.map(str::to_owned),
        album: text("album"),
        format,
        bitrate: bitrate.map(|n| n.round() as u32),
        size_bytes,
      },
      year: info
        .get("release_year")
        .and_then(Value::as_u64)
        .map(|year| year.to_string())
        .or_else(|| text("release_date"))
        .and_then(|date| year_of(&date)),
    })
  }

  fn search_songs(&self, query: &str) -> AppResult<Vec<Candidate>> {
    let encoded: String = url::form_urlencoded::byte_serialize(query.as_bytes()).collect();
    let music = format!("https://music.youtube.com/search?q={encoded}#songs");
    let items = format!("1:{SEARCH_RESULTS}");
    let plain = format!("ytsearch{SEARCH_RESULTS}:{query}");
    let result = self
      .json(&[
        "--flat-playlist",
        "--yes-playlist",
        "--playlist-items",
        &items,
        "--dump-single-json",
        &music,
      ])
      .or_else(|_| self.json(&["--flat-playlist", "--yes-playlist", "--dump-single-json", &plain]))?;
    Ok(
      result
        .get("entries")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
          let id = entry.get("id").and_then(Value::as_str)?;
          Some(Candidate {
            url: format!("https://music.youtube.com/watch?v={id}"),
            duration_ms: entry
              .get("duration")
              .filter(|d| d.is_number())
              .map(|d| seconds_to_ms(Some(d))),
          })
        })
        .collect(),
    )
  }

  fn cached_m4a(&self, source: &SongLink) -> bool {
    self.previews.complete(source.id())
  }

  fn audio_stream(&self, source: &SongLink, url: &str) -> AppResult<AudioPreview> {
    if let Some(token) = self.previews.open(source.id(), |offset| self.open_preview_body(url, offset)) {
      return Ok(AudioPreview::Cached(token));
    }
    Err(fetch_error("Audio stream unavailable"))
  }

  /// Reads the track from Spotify's embed page, which carries its data as JSON and needs no account.
  fn spotify_track(&self, id: &str) -> AppResult<SpotifyTrack> {
    let entity = self.spotify_entity("track", id)?;
    let title = entity
      .get("name")
      .or_else(|| entity.get("title"))
      .and_then(Value::as_str)
      .ok_or(DownloadError::NoMatch)?
      .to_owned();
    let artists = entity
      .get("artists")
      .and_then(Value::as_array)
      .into_iter()
      .flatten()
      .filter_map(|a| a.get("name").and_then(Value::as_str).map(str::to_owned))
      .collect();
    let cover = ["/visualIdentity/image", "/coverArt/sources"]
      .iter()
      .filter_map(|pointer| entity.pointer(pointer).and_then(Value::as_array))
      .flatten()
      .max_by_key(|image| {
        image
          .get("maxWidth")
          .or_else(|| image.get("width"))
          .and_then(Value::as_u64)
          .unwrap_or(0)
      })
      .and_then(|image| image.get("url").and_then(Value::as_str).map(str::to_owned));
    Ok(SpotifyTrack {
      title,
      artists,
      album: None,
      duration_ms: entity
        .get("duration")
        .and_then(Value::as_u64)
        .map_or(0, |ms| u32::try_from(ms).unwrap_or(u32::MAX)),
      cover,
      year: entity
        .pointer("/releaseDate/isoString")
        .and_then(Value::as_str)
        .and_then(year_of),
    })
  }

  fn fetch(&self, job: &FetchJob<'_>, progress: &mut dyn FnMut(FetchProgress)) -> AppResult<()> {
    if matches!(job.quality, AudioQuality::Original)
      && job.target.extension().is_some_and(|ext| ext == "m4a")
      && self.previews.save(job.source.id(), job).map_err(fetch_error)?
    {
      return Ok(());
    }
    let url = (job.resolve_url)()?;
    if job.cancelled.load(Ordering::Relaxed) {
      return Err(fetch_error("the download was cancelled"));
    }
    self.fetch_audio(&url, job, progress, &[]).or_else(|error| {
      if !matches!(&error, AppError::YoutubeDownloadBlocked(_)) || job.cancelled.load(Ordering::Relaxed) {
        return Err(error);
      }

      self
        .fetch_audio(&url, job, progress, &["--ignore-config", "--extractor-args", "youtube:player_client=android_vr"])
        .map_err(|fallback| {
          eprintln!("guest YouTube download failed: {fallback}");
          error
        })
    })
  }

  fn write_tags(&self, path: &Path, tags: &SongTags, cover: Option<&CoverSource>) -> AppResult<()> {
    let mut file = lofty::read_from_path(path).map_err(fetch_error)?;
    let tag = main_tag(&mut file).ok_or_else(|| AppError::Fetch(format!("{} cannot hold tags", path.display())))?;
    set_song_tags(tag, tags)?;
    embed_cover(&self.http, tag, path, cover);
    file.save_to_path(path, WriteOptions::default()).map_err(fetch_error)
  }
}

/// Keep any existing artwork if the requested cover cannot be retrieved or decoded.
pub(super) fn embed_cover(http: &ureq::Agent, tag: &mut lofty::tag::Tag, path: &Path, cover: Option<&CoverSource>) {
  let Some(cover) = cover else { return };
  match YtDlpMedia::square_cover(http, cover) {
    Ok(bytes) => {
      tag.remove_picture_type(PictureType::CoverFront);
      tag.push_picture(
        Picture::unchecked(bytes)
          .pic_type(PictureType::CoverFront)
          .mime_type(MimeType::Jpeg)
          .build(),
      );
    }
    Err(error) => eprintln!("cover of {} skipped: {error}", path.display()),
  }
}

impl YtDlpMedia {
  fn fetch_audio(
    &self,
    url: &str,
    job: &FetchJob<'_>,
    progress: &mut dyn FnMut(FetchProgress),
    args: &[&str],
  ) -> AppResult<()> {
    let stem = job.target.with_extension("");
    // a percent sign in the song name would otherwise start an output template field
    let output = format!("{}.%(ext)s", stem.display().to_string().replace('%', "%%"));
    let template = format!(
      "download:{PROGRESS_MARK} %(progress.downloaded_bytes)s %(progress.total_bytes,progress.total_bytes_estimate)s"
    );
    let _tools = self.tools.use_media_tools();
    let mut command = self.yt_dlp();
    command.args(args);
    command.args([
      "--newline",
      "--no-mtime",
      "--progress",
      "--progress-template",
      &template,
      "-o",
      &output,
    ]);
    match job.quality {
      AudioQuality::Original if job.target.extension().is_some_and(|ext| ext == "opus") =>
        command.args(["-f", job.stream_id.unwrap_or("bestaudio[acodec=opus]"), "-x", "--audio-format", "best"]),
      AudioQuality::Original => command.args(["-f", job.stream_id.unwrap_or(ORIGINAL_AUDIO_FORMAT)]),
      quality => command.args([
        "-f",
        "bestaudio",
        "--extract-audio",
        "--audio-format",
        "mp3",
        "--audio-quality",
        &format!("{}K", quality.kbps(0)),
      ]),
    };
    let mut child = command
      .arg(url)
      .stdout(Stdio::piped())
      .stderr(Stdio::piped())
      .spawn()
      .map_err(fetch_error)?;
    let mut stderr = child
      .stderr
      .take()
      .ok_or_else(|| fetch_error("yt-dlp has no error output"))?;
    let errors = thread::spawn(move || {
      let mut text = Vec::new();
      let _ = stderr.read_to_end(&mut text);
      text
    });
    let stdout = child.stdout.take().ok_or_else(|| fetch_error("yt-dlp has no output"))?;
    let child = Mutex::new(child);
    thread::scope(|scope| {
      scope.spawn(|| stop_when_cancelled(&child, job.cancelled));
      for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        if let Some(numbers) = line.trim().strip_prefix(PROGRESS_MARK) {
          let mut parts = numbers.split_whitespace().map(|n| n.parse::<f64>().ok());
          if let (Some(Some(done)), Some(Some(total))) = (parts.next(), parts.next())
            && total > 0.0
          {
            progress(FetchProgress::Downloading {
              fraction: (done / total).clamp(0.0, 1.0) as f32,
              // a song past 4 GB is no song, so the size saturates rather than wraps
              total_bytes: total.min(f64::from(u32::MAX)) as u32,
            });
          }
        } else if line.starts_with("[ExtractAudio]") || line.starts_with("[Fixup") {
          progress(FetchProgress::Converting);
        }
      }
    });
    let status = child
      .into_inner()
      .unwrap_or_else(PoisonError::into_inner)
      .wait()
      .map_err(fetch_error)?;
    let errors = errors.join().unwrap_or_default();
    if job.cancelled.load(Ordering::Relaxed) {
      remove_leftovers(&stem);
      return Err(fetch_error("the download was cancelled"));
    }
    if !status.success() {
      return Err(AppError::from_download_failure(last_error(&errors)));
    }
    if !job.target.exists() {
      return Err(AppError::Fetch(format!(
        "yt-dlp did not write {}",
        job.target.display()
      )));
    }
    Ok(())
  }
}

fn playlist_track_count(playlist: &Value) -> Option<u32> {
  u32::try_from(playlist["playlist_count"].as_u64()?).ok()
}

fn playlist_preview(
  data: &Value,
  list_key: &str,
  parse: impl Fn(&Value) -> Option<PlaylistSong>,
  max_entries: Option<u32>,
) -> AppResult<PlaylistPreview> {
  let entries = data[list_key]
    .as_array()
    .ok_or_else(|| AppError::Fetch("This playlist is unavailable".into()))?;
  let mut seen = HashSet::new();
  let songs: Vec<_> = entries
    .iter()
    .filter_map(parse)
    .filter(|song| seen.insert(song.url.clone()))
    .collect();
  Ok(PlaylistPreview {
    title: data["title"]
      .as_str()
      .or_else(|| data["name"].as_str())
      .unwrap_or("Imported playlist")
      .to_owned(),
    cover_url: None,
    skipped: u32::try_from(entries.len() - songs.len()).unwrap_or(u32::MAX),
    limit: max_entries.filter(|limit| entries.len() == *limit as usize),
    total: None,
    songs,
  })
}

fn youtube_playlist_song(entry: &Value) -> Option<PlaylistSong> {
  let id = entry["id"].as_str()?;
  let url = SongLink::parse(&format!("https://www.youtube.com/watch?v={id}"))
    .ok()?
    .url();
  let title = entry["title"].as_str()?;
  if matches!(title, "[Private video]" | "[Deleted video]")
    || matches!(
      entry["availability"].as_str(),
      Some("private" | "premium_only" | "subscriber_only" | "needs_auth")
    )
  {
    return None;
  }
  let facts = VideoFacts {
    title: title.to_owned(),
    channel: entry["channel"]
      .as_str()
      .or_else(|| entry["uploader"].as_str())
      .unwrap_or_default()
      .to_owned(),
    ..VideoFacts::default()
  };
  let (title, credits, album) = guess_tags(&facts);
  let artists = Artists::parse(&credits).map(|artists| artists.names().to_vec()).unwrap_or_default();
  Some(PlaylistSong {
    url,
    title,
    artists,
    album,
    duration_ms: entry
      .get("duration")
      .filter(|duration| duration.is_number())
      .map(|duration| seconds_to_ms(Some(duration))),
    cover_url: Some(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg")),
  })
}

fn spotify_playlist_song(entry: &Value) -> Option<PlaylistSong> {
  let uri = entry["uri"].as_str()?.strip_prefix("spotify:track:")?;
  let url = SongLink::parse(&format!("spotify:track:{uri}")).ok()?.url();
  let title = entry["title"].as_str()?.trim();
  let artists = Artists::parse(entry["subtitle"].as_str().unwrap_or_default())
    .map(|artists| artists.names().to_vec())
    .unwrap_or_default();
  (!title.is_empty()).then(|| PlaylistSong {
    url,
    title: title.to_owned(),
    artists,
    album: None,
    duration_ms: entry["duration"].as_u64().and_then(|duration| u32::try_from(duration).ok()),
    cover_url: None,
  })
}

fn seconds_to_ms(value: Option<&Value>) -> u32 {
  value.and_then(Value::as_f64).map_or(0, |seconds| {
    (seconds * 1000.0).round().clamp(0.0, f64::from(u32::MAX)) as u32
  })
}

/// Watches a running yt-dlp until it ends, stopping it as soon as the download is cancelled.
fn stop_when_cancelled(child: &Mutex<Child>, cancelled: &AtomicBool) {
  loop {
    {
      let mut child = child.lock().unwrap_or_else(PoisonError::into_inner);
      if !matches!(child.try_wait(), Ok(None)) {
        return;
      }
      if cancelled.load(Ordering::Relaxed) {
        kill_tree(&mut child);
        return;
      }
    }
    thread::sleep(Duration::from_millis(100));
  }
}

/// Removes what a stopped yt-dlp left next to `stem`: the audio file and its partial and intermediate files.
fn remove_leftovers(stem: &Path) {
  let (Some(folder), Some(name)) = (stem.parent(), stem.file_name().and_then(|n| n.to_str())) else {
    return;
  };
  let Ok(entries) = std::fs::read_dir(folder) else {
    return;
  };
  for entry in entries.flatten() {
    let file = entry.file_name();
    let Some(rest) = file
      .to_str()
      .and_then(|f| f.strip_prefix(name))
      .and_then(|f| f.strip_prefix('.'))
    else {
      continue;
    };
    // "<stem>.<ext>" and its ".part", ".ytdl" or ".temp" companions, never another song that only starts alike
    let mut parts = rest.split('.');
    let ext = parts.next().unwrap_or_default();
    let companion = parts.next();
    let is_ext = !ext.is_empty() && ext.len() <= 5 && ext.chars().all(|c| c.is_ascii_alphanumeric());
    let is_companion = companion.is_none_or(|c| c.starts_with("part") || c == "ytdl" || c == "temp");
    if is_ext && is_companion {
      let _ = std::fs::remove_file(entry.path());
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use lofty::file::TaggedFileExt as _;
  use lofty::tag::Accessor as _;

  use crate::application::ports::DownloadTools as _;
  use crate::domain::artists::Artists;
  use crate::domain::download::{SongLink, guess_tags};

  #[test]
  fn playlist_preview_keeps_order_and_counts_entries_it_cannot_queue() {
    let first = serde_json::json!({"id":"aBcDeFg1234", "title":"Artist - First"});
    let data = serde_json::json!({"title":"Mix", "entries":[
      &first, &first, {"id":"aBcDeFg1235", "title":"[Private video]"},
      {"id":"aBcDeFg1236", "title":"Artist - Second"}
    ]});
    let preview = playlist_preview(&data, "entries", youtube_playlist_song, None).unwrap();
    assert_eq!(preview.skipped, 2);
    assert_eq!(
      preview.songs.iter().map(|song| song.title.as_str()).collect::<Vec<_>>(),
      ["First", "Second"]
    );
  }

  /// Runs the whole pipeline against the real sites, keeping the tools in `<AIO_DATA_DIR>/tools`: `cargo test -- --ignored live_download`.
  #[test]
  #[ignore = "downloads the tools and a song from the internet"]
  fn live_download() {
    let dir = std::path::PathBuf::from(std::env::var("AIO_DATA_DIR").expect("set AIO_DATA_DIR"));
    let tools = Arc::new(ToolKit::new(dir.join("tools")));
    tools.install_missing(&std::sync::atomic::AtomicBool::new(false), &mut |_| {}).unwrap();
    assert!(tools.versions().complete(), "{:?}", tools.versions());
    let media = YtDlpMedia::new(tools, Arc::default());

    let link = SongLink::parse("https://www.youtube.com/watch?v=dQw4w9WgXcQ").unwrap();
    let video = media.video(&link.url()).unwrap();
    println!(
      "{:?} {:?} {:?}",
      guess_tags(&video.facts),
      video.audio.bitrate,
      video.thumbnail
    );

    let track = media.spotify_track("4cOdK2wGLETKBW3PvgPWqT").unwrap();
    let hits = media
      .search_songs(&format!("{} {}", track.artists.join(" "), track.title))
      .unwrap();
    println!("{} by {:?}, {} hits", track.title, track.artists, hits.len());
    assert!(!hits.is_empty());

    for quality in [AudioQuality::Original, AudioQuality::Mp3Low] {
      let target = std::env::temp_dir().join(format!("aio live 100% test.{}", quality.extension()));
      let _ = std::fs::remove_file(&target);
      let mut steps = 0;
      let tags = SongTags::new(
        "Never Gonna Give You Up",
        Artists::new(["Rick Astley"]).unwrap(),
        Some("Whenever"),
        Some(1987),
      )
      .unwrap();
      let cover = video.thumbnail.clone().map(|url| CoverSource::Web { url });
      media
        .fetch(
          &FetchJob {
            source: &link,
            tags: &tags,
            cover: cover.as_ref(),
            resolve_url: &|| Ok(video.url.clone()),
            quality,
            stream_id: None,
            target: &target,
            cancelled: &AtomicBool::new(false),
          },
          &mut |_| steps += 1,
        )
        .unwrap();
      media.write_tags(&target, &tags, cover.as_ref()).unwrap();
      let read = lofty::read_from_path(&target).unwrap();
      let tag = read.primary_tag().unwrap();
      assert_eq!(tag.artist().as_deref(), Some("Rick Astley"));
      assert_eq!(tag.pictures().len(), 1);
      println!(
        "{quality:?}: {} bytes, {steps} progress steps",
        std::fs::metadata(&target).unwrap().len()
      );
    }
  }
}
