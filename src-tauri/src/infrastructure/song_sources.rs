//! Search and audio adapters for Download more.

use std::collections::VecDeque;
use std::io::{Cursor, Read, Write};
use std::sync::{Arc, Mutex};
use std::sync::atomic::Ordering;
use std::time::Duration;

use dom_query::{Document, Selection};
use lofty::file::{AudioFile, FileType, TaggedFileExt};
use lofty::id3::v2::util::synchsafe::SynchsafeInteger;
use lofty::tag::Accessor;
use ureq::ResponseExt;
use url::Url;

use super::preview_audio::PreviewAudioCache;
use super::files::set_catalog_tags;
use super::media::{BROWSER_AGENT, embed_cover};
use super::tools::fetch_error;
use crate::application::error::AppResult;
use crate::application::ports::{AudioPreview, FetchJob, FetchProgress, MediaSource, SongFinder, SongSource};
use crate::application::views::{
  FoundCover, FoundSong, SongAudio, SongSearchContinuation, SongSearchCursor, SongSearchPage,
};
use crate::domain::download::{AudioFormat, Service, SongLink};

const CATALOGS: [(Service, &str, &str); 6] = [
  (Service::Hitparad, "https://hitparad.fm/tracks/", "script"),
  (
    Service::Muzrecord,
    "https://muzrecord.com/index.php",
    ".mr-song-row[data-track]",
  ),
  (Service::LiveMuz, "https://livemuz.com/search/", "li[data-track]"),
  (Service::Mp3Uk, "https://mp3uk.net/search/", ".search-track[data-track]"),
  (
    Service::Muzofond,
    "https://muzofond.fm/music/",
    "li.item, .playlist__item, li[data-url]",
  ),
  (Service::MuzSky, "https://muzsky.net/search/", ".nl-row"),
];

pub fn sources(media: Arc<dyn MediaSource>, finder: Arc<dyn SongFinder>, previews: Arc<PreviewAudioCache>) -> Vec<Arc<dyn SongSource>> {
  let http: ureq::Agent = ureq::Agent::config_builder().user_agent(BROWSER_AGENT).build().into();
  let mut sources: Vec<Arc<dyn SongSource>> = vec![Arc::new(Youtube { media, finder })];
  for (service, base, selector) in CATALOGS {
    sources.push(Arc::new(Catalog {
      service,
      base,
      selector,
      previews: previews.clone(),
      recent: Mutex::default(),
      http: http.clone(),
    }));
  }
  sources
}

struct Youtube {
  media: Arc<dyn MediaSource>,
  finder: Arc<dyn SongFinder>,
}

impl SongSource for Youtube {
  fn service(&self) -> Service {
    Service::YouTubeMusic
  }

  fn search(&self, query: &str, cursor: Option<SongSearchCursor>) -> AppResult<SongSearchPage> {
    self.finder.find_song_page(query, cursor)
  }

  fn details(&self, url: &str) -> AppResult<SongAudio> {
    self.media.video(url).map(|video| video.audio)
  }

  fn stream(&self, song: &SongLink, url: &str) -> AppResult<AudioPreview> {
    self.media.audio_stream(song, url)
  }

  fn download(&self, job: &FetchJob<'_>, progress: &mut dyn FnMut(FetchProgress)) -> AppResult<()> {
    self.media.fetch(job, progress)
  }
}

struct Catalog {
  recent: Mutex<VecDeque<FoundSong>>,
  previews: Arc<PreviewAudioCache>,
  service: Service,
  base: &'static str,
  selector: &'static str,
  http: ureq::Agent,
}

const PROBE_BYTES: u64 = 128 * 1024;
const MAX_PROBE_BYTES: u64 = 1024 * 1024;

// ID3v2 stores its payload length as four seven-bit bytes. Leave room for MPEG frames
// even when a large APIC frame precedes the album name.
fn read_prefix(mut input: impl Read) -> AppResult<Vec<u8>> {
  let mut bytes = Vec::new();
  input
    .by_ref()
    .take(PROBE_BYTES)
    .read_to_end(&mut bytes)
    .map_err(|_| unavailable())?;
  if bytes.len() as u64 == PROBE_BYTES && bytes.starts_with(b"ID3") {
    let size = u32::from_be_bytes([bytes[6], bytes[7], bytes[8], bytes[9]]);
    let end = 10 + u64::from(size.unsynch());
    let limit = (end + 16 * 1024).min(MAX_PROBE_BYTES);
    if end <= MAX_PROBE_BYTES && limit > PROBE_BYTES {
      input
        .take(limit - PROBE_BYTES)
        .read_to_end(&mut bytes)
        .map_err(|_| unavailable())?;
    }
  }
  Ok(bytes)
}

type Response = ureq::http::Response<ureq::Body>;

fn size(response: &Response) -> Option<u32> {
  let headers = response.headers();
  if response.status() == 206 {
    headers
      .get("content-range")?
      .to_str()
      .ok()?
      .rsplit_once('/')?
      .1
      .parse()
      .ok()
  } else {
    headers.get("content-length")?.to_str().ok()?.parse().ok()
  }
}

pub(super) fn clock_ms(clock: &str) -> Option<u32> {
  if !clock.contains(':') {
    return None;
  }
  clock
    .trim()
    .split(':')
    .try_fold(0u32, |value, part| {
      value.checked_mul(60)?.checked_add(part.parse().ok()?)
    })?
    .checked_mul(1000)
}

fn unavailable() -> crate::application::error::AppError {
  fetch_error("Service temporarily unavailable")
}

fn probe_audio(bytes: &[u8]) -> AppResult<(Option<u32>, Option<String>)> {
  let probe = lofty::probe::Probe::new(Cursor::new(bytes))
    .guess_file_type()
    .map_err(|_| unavailable())?;
  if probe.file_type() != Some(FileType::Mpeg) {
    // Embedded cover art can fill the entire range before the first frame.
    if bytes.len() as u64 == PROBE_BYTES && bytes.starts_with(b"ID3") {
      return Ok((None, None));
    }
    return Err(unavailable());
  }
  let file = probe
    .options(lofty::config::ParseOptions::new().read_cover_art(false))
    .read()
    .ok();
  let bitrate = file
    .as_ref()
    .and_then(|f| f.properties().audio_bitrate())
    .filter(|n| *n > 0);
  let album = file
    .as_ref()
    .and_then(|f| f.primary_tag().or_else(|| f.first_tag()))
    .and_then(|tag| tag.album())
    .map(|s| s.trim().to_owned())
    .filter(|s| !s.is_empty());
  Ok((bitrate, album))
}

fn number(value: &serde_json::Value) -> Option<u32> {
  value.as_u64()?.try_into().ok()
}

fn hitparad_list(value: &serde_json::Value) -> Option<&serde_json::Value> {
  match value {
    serde_json::Value::Object(map) if value["source"]["entity"] == "query" && map.contains_key("list") => Some(value),
    serde_json::Value::Object(map) => map.values().find_map(hitparad_list),
    serde_json::Value::Array(items) => items.iter().find_map(hitparad_list),
    _ => None,
  }
}

fn page_cursor(link: Url) -> SongSearchCursor {
  SongSearchCursor {
    songs: Some(SongSearchContinuation::Query {
      token: link.to_string(),
    }),
    videos: None,
  }
}

impl Catalog {
  fn address(&self, base: &Url, href: &str) -> Option<Url> {
    let mut url = base.join(href.trim()).ok()?;
    if url.scheme() == "http" {
      url.set_scheme("https").ok()?;
    }
    (SongLink::parse(url.as_str()).ok()?.service() == self.service).then_some(url)
  }

  fn checked_audio(&self, url: &Url) -> bool {
    if url.scheme() != "https"
      || url.port().is_some()
      || !url.username().is_empty()
      || url.password().is_some()
      || url.fragment().is_some()
      || url.host_str().and_then(Service::audio_host) != Some(self.service)
    {
      return false;
    }
    let path = url.path();
    match self.service {
      Service::Hitparad => {
        url
          .host_str()
          .is_some_and(|host| host.starts_with("dl") && host.ends_with(".hitparad.fm"))
          && path.len() > 1
          && !path[1..].contains('/')
      }
      Service::Muzrecord => {
        path.ends_with(".mp3")
          && ["/files/", "/mp3/", "/uploads/files/"]
            .iter()
            .any(|prefix| path.starts_with(prefix))
      }
      Service::LiveMuz => path.starts_with("/getlk/") && path.ends_with(".mp3"),
      Service::Mp3Uk => path.starts_with("/load/") && path.ends_with(".mp3"),
      Service::MuzSky => {
        url.host_str() == Some("dl.muzsky.net")
          && path == "/"
          && url
            .query_pairs()
            .any(|(key, value)| key == "h" && !value.trim().is_empty())
      }
      Service::Muzofond => path != "/" && !path.starts_with("/music/") && !path.starts_with("/search/"),
      _ => false,
    }
  }

  fn page_address(&self, base: &Url, href: &str) -> Option<Url> {
    if href.trim().is_empty() {
      return None;
    }
    let url = self.address(base, href)?;
    let root = Url::parse(self.base).ok()?;
    (url.fragment().is_none()
      && ((url.host_str() == root.host_str() && url.path().starts_with(root.path()))
        || (self.service == Service::Mp3Uk
          && url.host_str() != root.host_str()
          && (url.path() == "/" || url.path().starts_with("/page/")))))
    .then_some(url)
  }

  fn hitparad_page(&self, base: &Url, document: &Document) -> AppResult<SongSearchPage> {
    // The page embeds the search list in numbered JSON records split across script tags.
    let mut records = String::new();
    for script in document.select(self.selector).iter() {
      let text = script.text();
      let Some(payload) = text
        .trim()
        .trim_end_matches(';')
        .strip_prefix("self.__next_f.push(")
        .and_then(|v| v.strip_suffix(')'))
      else {
        continue;
      };
      if let Ok((1, chunk)) = serde_json::from_str::<(u8, String)>(payload) {
        records.push_str(&chunk);
      }
    }
    for line in records
      .lines()
      .filter(|line| line.contains("\"source\"") && line.contains("\"list\""))
    {
      let Some((_, json)) = line.split_once(':') else {
        continue;
      };
      let Ok(value) = serde_json::from_str::<serde_json::Value>(json) else {
        continue;
      };
      let Some(group) = hitparad_list(&value) else { continue };
      let pagination = &group["source"]["pagination"];
      let rows = group["list"].as_array().ok_or_else(unavailable)?;
      let songs: Vec<_> = rows
        .iter()
        .filter_map(|row| {
          let title = row["title"].as_str()?.trim();
          let audio = self.address(base, row["play"].as_str()?)?;
          if title.is_empty() || !self.checked_audio(&audio) {
            return None;
          }
          let cover = row["imageInfo"]["imageUrl"]
            .as_str()
            .and_then(|s| Url::parse(s).ok())
            .filter(|url| url.scheme() == "https")
            .map(|url| FoundCover {
              thumb: url.to_string(),
              full: url.to_string(),
            });
          Some(FoundSong {
            video_url: audio.to_string(),
            title: title.to_owned(),
            artists: row["artist"]
              .as_str()
              .map(str::trim)
              .filter(|s| !s.is_empty())
              .map(str::to_owned)
              .into_iter()
              .collect(),
            album: row["albumsList"][0]["title"]
              .as_str()
              .map(str::trim)
              .filter(|s| !s.is_empty())
              .map(str::to_owned),
            duration_ms: number(&row["duration"]).and_then(|n| n.checked_mul(1000)),
            cover,
            bitrate: number(&row["bitrate"]).filter(|n| *n > 0),
          })
        })
        .collect();
      let total = number(&pagination["totalItems"]);
      if songs.is_empty() && (!rows.is_empty() || total != Some(0)) {
        return Err(unavailable());
      }
      let next = number(&pagination["page"])
        .and_then(|n| n.checked_add(1))
        .filter(|n| !songs.is_empty() && number(&pagination["lastPage"]).is_some_and(|last| *n <= last))
        .and_then(|n| self.page_address(base, &format!("?page={n}")))
        .filter(|url| url != base)
        .map(page_cursor);
      return Ok(SongSearchPage { songs, total, next });
    }
    Err(unavailable())
  }

  fn page(&self, base: &Url, html: &str) -> AppResult<SongSearchPage> {
    let document = Document::from(html);
    if self.service == Service::Hitparad {
      return self.hitparad_page(base, &document);
    }
    let rows = document.select(self.selector);
    let songs: Vec<_> = rows.iter().filter_map(|row| self.song(base, row)).collect();
    if songs.is_empty() {
      let empty = document
        .select(".empty-state, .no-results, .search-empty, .not-found, .nl-empty")
        .text()
        .to_lowercase();
      let empty_record = self.service == Service::Muzrecord
        && document
          .select(".berrors")
          .text()
          .contains("поиск по сайту не дал никаких результатов");
      if !rows.is_empty()
        || !(empty_record
          || empty.contains("не найден")
          || empty.contains("нет результатов")
          || empty.contains("no results"))
      {
        return Err(unavailable());
      }
      return Ok(SongSearchPage {
        songs,
        next: None,
        total: Some(0),
      });
    }
    let next = document
      .select_single("a[rel=next], .pagination a.next, .pagination .active + li a, a.pagination__link.active + a")
      .attr("href")
      .and_then(|href| self.page_address(base, &href))
      .filter(|link| link != base)
      .map(page_cursor);
    let total = document
      .select_single("[data-total]")
      .attr("data-total")
      .and_then(|n| n.parse::<u32>().ok())
      .filter(|n| *n as usize >= songs.len());
    Ok(SongSearchPage { songs, next, total })
  }

  fn song(&self, base: &Url, row: Selection<'_>) -> Option<FoundSong> {
    let attr = |name| row.attr(name).map(|v| v.to_string());
    let text = |selector| row.select_single(selector).text().trim().to_owned();
    let child = |selector, name| row.select_single(selector).attr(name).map(|v| v.to_string());
    let (path, title, artist, duration_ms, image) = match self.service {
      Service::LiveMuz => {
        let data: serde_json::Value = serde_json::from_str(&attr("data-track")?).ok()?;
        let field = |key: &str| data[key].as_str().map(str::to_owned);
        let seconds = field("duration")
          .and_then(|v| v.parse::<u32>().ok())
          .or_else(|| data["duration"].as_u64()?.try_into().ok());
        (
          field("url")?,
          field("title")?,
          field("artist").unwrap_or_default(),
          seconds.and_then(|s| s.checked_mul(1000)),
          field("img"),
        )
      }
      Service::Mp3Uk | Service::Muzrecord => (
        attr("data-track")?,
        attr("data-title")?,
        attr("data-artist").unwrap_or_default(),
        clock_ms(&text(".track-time:not(.track-data)")),
        attr("data-img"),
      ),
      Service::MuzSky => (
        child(".list-songs", "data-id")?,
        text(".nl-name"),
        text(".nl-artist"),
        clock_ms(&text(".nl-time, .nl-dur")).or_else(|| clock_ms(&child(".list-songs", "duration-minute")?)),
        child(".nl-cover", "src"),
      ),
      Service::Muzofond => {
        let data = |key| attr(key).or_else(|| row.select_single(&format!("[{key}]")).attr(key).map(|v| v.to_string()));
        let path = data("data-url").or_else(|| child("a[download], a.download, a[href*='.mp3']", "href"))?;
        let duration = data("data-duration").unwrap_or_else(|| text(".time, .duration"));
        (
          path,
          data("data-title").unwrap_or_else(|| text(".track, .title")),
          data("data-artist").unwrap_or_else(|| text(".artist")),
          clock_ms(&duration).or_else(|| duration.parse::<u32>().ok()?.checked_mul(1000)),
          data("data-img").or_else(|| child("img", "data-src")),
        )
      }
      _ => return None,
    };
    let title = title.trim().to_owned();
    if title.is_empty() || path.trim().is_empty() {
      return None;
    }
    let audio = self.address(base, &path)?;
    if !self.checked_audio(&audio) {
      return None;
    }
    let cover = image
      .filter(|url| !url.is_empty() && !url.contains("no-cover") && !url.contains("no_image"))
      .and_then(|url| base.join(&url).ok())
      .filter(|url| url.scheme() == "https")
      .map(|url| FoundCover {
        thumb: url.to_string(),
        full: url.to_string(),
      });
    let bitrate = attr("data-bitrate")
      .unwrap_or_else(|| text(".bitrate, .kbps"))
      .split_whitespace()
      .next()
      .and_then(|value| value.parse().ok())
      .filter(|n| *n > 0);
    Some(FoundSong {
      video_url: audio.to_string(),
      title,
      artists: (!artist.trim().is_empty())
        .then(|| artist.trim().to_owned())
        .into_iter()
        .collect(),
      album: attr("data-album"),
      duration_ms,
      cover,
      bitrate,
    })
  }

  fn validate_audio(&self, url: &str) -> AppResult<()> {
    if Url::parse(url).is_ok_and(|url| self.checked_audio(&url)) {
      Ok(())
    } else {
      Err(unavailable())
    }
  }

  fn audio(&self, url: &str, partial: bool, offset: u64) -> AppResult<Response> {
    self.request_audio(url, partial, offset).or_else(|error| {
      if self.service != Service::MuzSky || partial || offset != 0 { return Err(error); }
      let original = self.recent.lock().unwrap().iter().find(|song| song.video_url == url).cloned();
      let Some(original) = original else { return self.request_audio(url, false, 0) };
      let results = self.search(&format!("{} {}", original.artists.join(" "), original.title), None)?;
      let mut matches = results.songs.iter().filter(|song| {
        song.title == original.title && song.artists == original.artists && song.duration_ms == original.duration_ms
      });
      let fresh = matches.next().ok_or_else(unavailable)?;
      if matches.next().is_some() { return Err(error); }
      self.request_audio(&fresh.video_url, false, 0)
    })
  }

  fn request_audio(&self, url: &str, partial: bool, offset: u64) -> AppResult<Response> {
    self.validate_audio(url)?;
    let mut request = self
      .http
      .get(url)
      .header("Referer", self.base)
      .header("Accept-Encoding", "identity");
    if offset > 0 {
      request = request.header("Range", format!("bytes={offset}-"));
    } else if partial {
      request = request.header("Range", format!("bytes=0-{}", MAX_PROBE_BYTES - 1));
    }
    let response = request
      .config()
      .timeout_global(Some(Duration::from_secs(if partial { 15 } else { 180 })))
      .build()
      .call()
      .map_err(|_| unavailable())?;
    if response
      .headers()
      .get("content-type")
      .and_then(|v| v.to_str().ok())
      .is_some_and(|v| {
        let mime = v.to_ascii_lowercase();
        mime.starts_with("text/") || mime.contains("json") || mime.contains("xml")
      })
    {
      return Err(unavailable());
    }
    Ok(response)
  }
}

impl SongSource for Catalog {
  fn service(&self) -> Service {
    self.service
  }

  fn search(&self, query: &str, cursor: Option<SongSearchCursor>) -> AppResult<SongSearchPage> {
    let mut url = Url::parse(self.base).map_err(fetch_error)?;
    if let Some(cursor) = cursor {
      let Some(SongSearchContinuation::Query { token }) = cursor.songs else {
        return Err(unavailable());
      };
      url = self.page_address(&url, &token).ok_or_else(unavailable)?;
    } else if self.service == Service::Muzrecord {
      url
        .query_pairs_mut()
        .append_pair("do", "search")
        .append_pair("subaction", "search")
        .append_pair("story", query);
    } else if self.service == Service::Hitparad {
      let slug = query.split_whitespace().collect::<Vec<_>>().join("-").to_lowercase();
      url
        .path_segments_mut()
        .map_err(|_| unavailable())?
        .pop_if_empty()
        .push(&slug);
    } else if self.service == Service::Muzofond {
      url
        .path_segments_mut()
        .map_err(|_| fetch_error("Invalid search path"))?
        .pop_if_empty()
        .push(query);
    } else {
      url.query_pairs_mut().append_pair("q", query);
    }
    let mut response = self
      .http
      .get(url.as_str())
      .config()
      .timeout_global(Some(Duration::from_secs(20)))
      .build()
      .call()
      .map_err(|_| unavailable())?;
    let base = self
      .page_address(&url, &response.get_uri().to_string())
      .ok_or_else(unavailable)?;
    let html = response.body_mut().read_to_string().map_err(|_| unavailable())?;
    let page = self.page(&base, &html)?;
    if self.service == Service::MuzSky {
      let mut recent = self.recent.lock().unwrap();
      for song in &page.songs {
        recent.push_front(song.clone());
      }
      recent.truncate(512);
    }
    Ok(page)
  }

  fn details(&self, url: &str) -> AppResult<SongAudio> {
    let mut response = self.audio(url, true, 0)?;
    let size_bytes = size(&response);
    let bytes = read_prefix(response.body_mut().as_reader())?;
    let (bitrate, album) = probe_audio(&bytes)?;
    Ok(SongAudio {
      stream_id: None,
      album,
      format: AudioFormat::Mp3,
      bitrate,
      size_bytes,
    })
  }

  fn stream(&self, _: &SongLink, url: &str) -> AppResult<AudioPreview> {
    self.validate_audio(url)?;
    self.previews.open(url, |offset| {
      let response = self.audio(url, false, offset).map_err(std::io::Error::other)?;
      if offset > 0 && response.status() != 206 { return Err(std::io::ErrorKind::Unsupported.into()); }
      let len = size(&response).map(u64::from).unwrap_or_default();
      Ok((len, response.into_body().into_reader()))
    }).map(AudioPreview::Cached).ok_or_else(unavailable)
  }

  fn download(&self, job: &FetchJob<'_>, progress: &mut dyn FnMut(FetchProgress)) -> AppResult<()> {
    let mut output = tempfile::NamedTempFile::new_in(
      job
        .target
        .parent()
        .ok_or_else(|| fetch_error("Missing download folder"))?,
    )
    .map_err(fetch_error)?;
    let mut total = None;
    if !self.previews.copy_complete(job.source.id(), &mut output).map_err(fetch_error)? {
      let url = (job.resolve_url)()?;
      let mut response = self.audio(&url, false, 0)?;
      total = size(&response).filter(|n| *n > 0);
      let mut input = response.body_mut().as_reader();
      let mut buffer = [0; 65536];
      let mut received = 0u64;
      loop {
        if job.cancelled.load(Ordering::Relaxed) {
          return Err(fetch_error("the download was cancelled"));
        }
        let n = input.read(&mut buffer).map_err(|_| unavailable())?;
        if n == 0 {
          break;
        }
        output.write_all(&buffer[..n]).map_err(fetch_error)?;
        received += n as u64;
        if let Some(total_bytes) = total {
          progress(FetchProgress::Downloading {
            fraction: received as f32 / total_bytes as f32,
            total_bytes,
          });
        }
      }
    }
    let mut file = lofty::read_from(&mut output.reopen().map_err(fetch_error)?).map_err(|_| unavailable())?;
    if file.file_type() != FileType::Mpeg
      || file.properties().duration().is_zero()
      || total.is_some_and(|expected| output.as_file().metadata().map_or(true, |m| m.len() != u64::from(expected)))
    {
      return Err(unavailable());
    }
    if job.cancelled.load(Ordering::Relaxed) {
      return Err(fetch_error("the download was cancelled"));
    }
    progress(FetchProgress::Tagging);
    let tag = set_catalog_tags(&mut file, job.tags).ok_or_else(unavailable)?;
    embed_cover(&self.http, tag, job.target, job.cover);
    file.save_to(&mut output.reopen().map_err(fetch_error)?, lofty::config::WriteOptions::default())
      .map_err(fetch_error)?;
    output.persist_noclobber(job.target).map_err(fetch_error)?;
    Ok(())
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn catalog(service: Service) -> Catalog {
    let (_, base, selector) = CATALOGS.into_iter().find(|row| row.0 == service).unwrap();
    Catalog {
      service,
      base,
      selector,
      previews: Arc::default(),
      recent: Mutex::default(),
      http: ureq::Agent::new_with_defaults(),
    }
  }

  fn parse(service: Service, html: &str) -> AppResult<SongSearchPage> {
    let catalog = catalog(service);
    catalog.page(&Url::parse(catalog.base).unwrap(), html)
  }

  #[test]
  fn minimal_rows_need_only_a_title_and_audio() {
    for (service, html) in [
      (
        Service::LiveMuz,
        r#"<li data-track='{"title":"Test","url":"/getlk/test.mp3"}'></li>"#,
      ),
      (
        Service::Mp3Uk,
        r#"<div class="search-track" data-title="Test" data-track="/load/123.mp3"></div>"#,
      ),
      (
        Service::MuzSky,
        r#"<div class="nl-row"><div class="list-songs" data-id="https://dl.muzsky.net/?h=123"></div><span class="nl-name">Test</span></div>"#,
      ),
      (
        Service::Muzofond,
        r#"<li class="item"><span class="track">Test</span><button data-url="/audio/123.mp3"></button></li>"#,
      ),
    ] {
      let page = parse(service, html).unwrap();
      assert_eq!(page.songs.len(), 1);
      let song = &page.songs[0];
      assert_eq!(song.title, "Test");
      assert_eq!(song.bitrate, None);
      assert_eq!(song.duration_ms, None);
      assert!(song.artists.is_empty());
    }
  }

  #[test]
  fn hitparad_reads_embedded_results_and_continuation() {
    let group = serde_json::json!({"source":{"entity":"query","pagination":{"page":1,"lastPage":2,"totalItems":101}},"list":[
      {"title":"Wrong host","play":"https://other.example/track"},
      {"title":"Alive","artist":"Paco Versailles","play":"https://dl3s5.hitparad.fm/test","duration":208,"bitrate":320,"albumsList":[{"title":"Test"}]}
    ]});
    let record = serde_json::json!([1, format!("e:[{group}]")]);
    let page = parse(
      Service::Hitparad,
      &format!("<script>self.__next_f.push({record})</script>"),
    )
    .unwrap();
    assert_eq!(page.total, Some(101));
    assert_eq!(page.songs.len(), 1);
    assert_eq!(page.songs[0].bitrate, Some(320));
    assert_eq!(page.songs[0].album.as_deref(), Some("Test"));
    assert!(page.next.is_some());
  }

  #[test]
  fn muzrecord_uses_duration_instead_of_publication_date() {
    let page=parse(Service::Muzrecord,r#"<div class="mr-song-row" data-track="https://s.muzrecord.com/files/test.mp3" data-title="Test"><div class="track-data track-time">25 октября</div><div class="track-time">03:07</div></div>"#).unwrap();
    assert_eq!(page.songs[0].duration_ms, Some(187000));
    assert_eq!(
      parse(
        Service::Muzrecord,
        r#"<div class="berrors">К сожалению, поиск по сайту не дал никаких результатов.</div>"#
      )
      .unwrap()
      .total,
      Some(0)
    );
  }

  #[test]
  fn empty_results_are_distinct_from_unknown_markup() {
    let empty = parse(
      Service::LiveMuz,
      r#"<div class="empty-state">По запросу ничего не найдено.</div>"#,
    )
    .unwrap();
    assert_eq!(empty.total, Some(0));
    for (service, _, _) in CATALOGS {
      for html in [
        "",
        "<main>New layout</main>",
        "<title>403 Forbidden</title>",
        "<div class='empty-state'>Please sign in</div>",
      ] {
        assert_eq!(parse(service, html).unwrap_err().to_string(), unavailable().to_string());
      }
    }
  }

  #[test]
  fn broken_rows_and_invalid_continuations_are_not_followed() {
    let page = parse(
      Service::Mp3Uk,
      r#"
      <div class="search-track" data-title=" " data-track="/load/1.mp3"></div>
      <div class="search-track" data-title="Ad" data-track="https://other.example/load/2.mp3"></div>
      <div class="search-track" data-title="Not audio" data-track="/login"></div>
      <div class="search-track" data-title="Valid" data-track="/load/3.mp3"><span class="track-time">3:20</span></div>
      <a rel="next" href="https://other.example/search/?page=2"></a>"#,
    )
    .unwrap();
    assert_eq!(page.songs.len(), 1);
    assert_eq!(page.songs[0].duration_ms, Some(200_000));
    assert!(page.next.is_none());
  }

  #[test]
  fn malformed_json_does_not_hide_other_live_muz_results() {
    let page = parse(
      Service::LiveMuz,
      r#"
      <li data-track='invalid'></li>
      <li data-track='{"url":"/getlk/test.mp3","title":"Test","duration":"205"}'></li>
      <a rel="next" href="?q=test&amp;page=2"></a>"#,
    )
    .unwrap();
    assert_eq!(page.songs.len(), 1);
    assert_eq!(page.songs[0].duration_ms, Some(205_000));
    assert!(page.next.is_some());
  }

  #[test]
  fn large_id3_prefix_keeps_album_and_bitrate() {
    let mut tag = b"APIC\0\x02\0\0\0\0".to_vec();
    tag.resize(10 + PROBE_BYTES as usize, 0);
    tag.extend_from_slice(b"TALB\0\0\0\x05\0\0\0Test");
    let mut file = b"ID3\x03\0\0".to_vec();
    file.extend_from_slice(&(tag.len() as u32).synch().unwrap().to_be_bytes());
    file.extend_from_slice(&tag);
    let mut frame = [0; 417];
    frame[..4].copy_from_slice(&[0xff, 0xfb, 0x90, 0]);
    for _ in 0..100 {
      file.extend_from_slice(&frame);
    }
    let bytes = read_prefix(file.as_slice()).unwrap();
    assert!(bytes.len() < file.len());
    assert_eq!(probe_audio(&bytes).unwrap(), (Some(128), Some("Test".to_owned())));
  }

  #[test]
  fn bad_audio_links_or_error_pages_are_unavailable() {
    for href in [
      "https://dl.muzsky.net/?h=",
      "https://muzsky.net/",
      "https://dl.muzsky.net.evil.example/?h=x",
    ] {
      assert!(!catalog(Service::MuzSky).checked_audio(&Url::parse(href).unwrap()));
    }
    for body in ["", "<html>error</html>", "failed to get file info: nil"] {
      assert!(probe_audio(body.as_bytes()).is_err());
    }
  }
}
