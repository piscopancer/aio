//! YouTube Music, asked through the search its own web player uses, which needs no key. Its songs are releases with an
//! album and a cover; when none of them is the song asked, its videos are asked too, since many songs exist there only
//! as uploads named `Artist - Title`. The same search finds the songs to download by name.

use serde::Serialize;
use serde_json::Value;

use super::{RESULTS, ReadJson, agent};
use crate::application::error::AppResult;
use crate::application::ports::{SongFinder, SongLookup, TagFinder};
use crate::application::views::{
  FoundCover, FoundPlaylist, FoundSong, SongFinds, SongSearchContinuation, SongSearchCursor, SongSearchPage, TagMatch,
  TagSource,
};
use crate::domain::tag_search::{answers_title, credits, split_credit, upload_credit};
use crate::infrastructure::tools::fetch_error;

const SEARCH: &str = "https://music.youtube.com/youtubei/v1/search?prettyPrint=false";

/// The web player the search answers as; an outdated version is still served.
const CLIENT: (&str, &str) = ("WEB_REMIX", "1.20241106.01.00");

/// The web player's search filters.
const SONGS: &str = "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D";
const VIDEOS: &str = "EgWKAQIQAWoKEAkQChAFEAMQBA%3D%3D";
const PLAYLISTS: &str = "Eg-KAQwIABAAGAAgACgBMABqChAEEAMQCRAFEAo%3D";

/// What separates the parts of a result's second line, such as `Artist • Album • 3:15`.
const SEPARATOR: &str = " • ";

/// The kinds of page a part of a result's second line leads to.
const ARTIST_PAGE: &str = "MUSIC_PAGE_TYPE_ARTIST";
const ALBUM_PAGE: &str = "MUSIC_PAGE_TYPE_ALBUM";

#[derive(Serialize)]
struct Query<'a> {
  context: Context,
  query: &'a str,
  params: &'a str,
}

#[derive(Serialize)]
struct Context {
  client: Client,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Client {
  client_name: &'static str,
  client_version: &'static str,
  hl: &'static str,
}

/// A piece of a result's line, with the kind of page it leads to when it is a link.
struct Run<'a> {
  text: &'a str,
  page: Option<&'a str>,
}

fn search_shelves(answer: &Value) -> impl Iterator<Item = &Value> {
  answer
    .pointer("/contents/tabbedSearchResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents")
    .and_then(Value::as_array)
    .into_iter()
    .flatten()
    .filter_map(|section| section.get("musicShelfRenderer"))
}

fn rows(rows: Option<&Value>) -> &[Value] {
  rows.and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default()
}

/// The results of a search answer, each a `musicResponsiveListItemRenderer`.
fn items(answer: &Value) -> impl Iterator<Item = &Value> {
  search_shelves(answer)
    .flat_map(|shelf| rows(shelf.get("contents")))
    .filter_map(|item| item.get("musicResponsiveListItemRenderer"))
}

fn row_continuation(items: &[Value]) -> Option<SongSearchContinuation> {
  let token = items.iter().find_map(|item| {
    item.pointer("/continuationItemRenderer/continuationEndpoint/continuationCommand/token")?.as_str()
  })?;
  Some(SongSearchContinuation::Body { token: token.to_owned() })
}

fn shelf_continuation(shelf: &Value) -> Option<SongSearchContinuation> {
  if let Some(token) = shelf
    .pointer("/continuations/0/nextContinuationData/continuation")
    .and_then(Value::as_str)
  {
    return Some(SongSearchContinuation::Query { token: token.to_owned() });
  }
  row_continuation(shelf_rows(shelf))
}

fn shelf_rows(shelf: &Value) -> &[Value] {
  rows(shelf.get("contents").or_else(|| shelf.get("items")))
}

/// The pieces of a result's `column`th line: the title, then the line of credits.
fn runs(item: &Value, column: usize) -> Vec<Run<'_>> {
  item
    .pointer(&format!(
      "/flexColumns/{column}/musicResponsiveListItemFlexColumnRenderer/text/runs"
    ))
    .and_then(Value::as_array)
    .into_iter()
    .flatten()
    .filter_map(|run| {
      Some(Run {
        text: run.get("text")?.as_str()?,
        page: run
          .pointer("/navigationEndpoint/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType")
          .and_then(Value::as_str),
      })
    })
    .collect()
}

/// The parts of a result's line between its separators.
fn parts<'a>(runs: &'a [Run<'a>]) -> Vec<&'a [Run<'a>]> {
  runs.split(|run| run.text == SEPARATOR).collect()
}

fn text(runs: &[Run<'_>]) -> String {
  runs.iter().map(|run| run.text).collect()
}

/// The length a clock such as `5:53` or `1:02:07` shows.
fn clock_ms(clock: &str) -> Option<u32> {
  clock
    .split(':')
    .try_fold(0u32, |seconds, part| Some(seconds * 60 + part.parse::<u32>().ok()?))
    .filter(|_| clock.contains(':'))
    .map(|seconds| seconds * 1000)
}

/// The id of the video a result plays.
fn video_id(item: &Value) -> Option<&str> {
  item.pointer("/playlistItemData/videoId")?.as_str()
}

fn watch_url(id: &str) -> String {
  format!("https://music.youtube.com/watch?v={id}")
}

fn playlist(item: &Value) -> Option<FoundPlaylist> {
  let id = item.pointer("/navigationEndpoint/browseEndpoint/browseId")?.as_str()?.strip_prefix("VL")?;
  if id.starts_with("RD") {
    return None;
  }
  let title = text(&runs(item, 0));
  if title.is_empty() {
    return None;
  }
  let cover_url = item
    .pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails")
    .and_then(Value::as_array)
    .and_then(|images| images.last())
    .and_then(|image| image["url"].as_str())
    .map(str::to_owned);
  let credits = runs(item, 1);
  let mut author = None;
  let mut track_count = None;
  for part in parts(&credits).into_iter().map(text) {
    let part = part.trim();
    if let Some(count) = part.strip_suffix(" songs").or_else(|| part.strip_suffix(" song")) {
      track_count = track_count.or_else(|| count.replace(',', "").parse().ok());
    } else if author.is_none() && !part.is_empty() && part != "Playlist" {
      author = Some(part.to_owned());
    }
  }
  Some(FoundPlaylist {
    url: format!("https://www.youtube.com/playlist?list={id}"),
    title,
    author,
    cover_url,
    track_count,
  })
}

/// A found song, which names its artists, album and length, with its album cover at any size.
fn song(item: &Value) -> Option<FoundSong> {
  let title = text(&runs(item, 0));
  let credits = runs(item, 1);
  let parts = parts(&credits);
  let thumbnail = item
    .pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails")?
    .as_array()?
    .last()?
    .get("url")?
    .as_str()?;
  // the address ends in the size it is served at, such as `=w120-h120-l90-rj`
  let (base, _) = thumbnail.rsplit_once('=')?;
  Some(FoundSong {
    video_url: watch_url(video_id(item)?),
    artists: split_credit(&text(parts.first()?)),
    album: credits
      .iter()
      .find(|run| run.page == Some(ALBUM_PAGE))
      .map(|run| run.text.to_owned()),
    duration_ms: parts.last().and_then(|part| clock_ms(&text(part))),
    cover: Some(FoundCover {
      thumb: format!("{base}=w250-h250-l90-rj"),
      full: format!("{base}=w1200-h1200-l90-rj"),
    }),
    title,
  })
}

/// A found video: its artist and title come from its name when it is named `Artist - Title`, or else the channel is
/// the artist when it is an artist's own; its picture is the video's.
fn video(item: &Value) -> Option<FoundSong> {
  let name = text(&runs(item, 0));
  let credits = runs(item, 1);
  let parts = parts(&credits);
  let channel = parts.first()?;
  let (artists, title) = match upload_credit(&name) {
    Some((artist, title)) => (split_credit(&artist), title),
    None if channel.iter().any(|run| run.page == Some(ARTIST_PAGE)) => (vec![text(channel)], name),
    None => (Vec::new(), name),
  };
  let id = video_id(item)?;
  let picture = format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg");
  Some(FoundSong {
    video_url: watch_url(id),
    title,
    artists,
    album: None,
    duration_ms: parts.last().and_then(|part| clock_ms(&text(part))),
    cover: Some(FoundCover {
      thumb: picture.clone(),
      full: picture,
    }),
  })
}

/// The tags a found song gives, which never include a year, numbers or a genre.
fn tag_match(found: FoundSong) -> TagMatch {
  TagMatch {
    source: TagSource::YoutubeMusic,
    title: found.title,
    artists: found.artists,
    composers: Vec::new(),
    lyricists: Vec::new(),
    album: found.album,
    year: None,
    track_no: None,
    disc_no: None,
    genre: None,
    duration_ms: found.duration_ms,
    cover: found.cover,
  }
}

pub struct YoutubeMusic {
  http: ureq::Agent,
}

impl YoutubeMusic {
  pub fn new() -> Self {
    Self { http: agent() }
  }

  fn search<T>(&self, words: &str, filter: &str, read: fn(&Value) -> Option<T>) -> AppResult<Vec<T>> {
    let answer = self.search_response(words, filter, None)?;
    Ok(items(&answer).filter_map(read).take(RESULTS).collect())
  }

  fn search_response(
    &self,
    words: &str,
    filter: &str,
    continuation: Option<&SongSearchContinuation>,
  ) -> AppResult<Value> {
    let (client_name, client_version) = CLIENT;
    let context = Context {
      client: Client {
        client_name,
        client_version,
        hl: "en",
      },
    };
    let url = match continuation {
      Some(SongSearchContinuation::Query { token }) => {
        // The API can return an already URL-encoded token.
        let encoded: String = url::form_urlencoded::byte_serialize(token.as_bytes()).collect();
        let token = encoded.replace("%25", "%");
        format!("{SEARCH}&ctoken={token}&continuation={token}")
      }
      _ => SEARCH.to_owned(),
    };
    let body = match continuation {
      Some(SongSearchContinuation::Body { token }) => {
        serde_json::to_string(&serde_json::json!({ "context": context, "continuation": token }))
      }
      _ => serde_json::to_string(&Query { context, query: words, params: filter }),
    };
    self
      .http
      .post(url.as_str())
      .header("Content-Type", "application/json")
      .header("Origin", "https://music.youtube.com")
      .send(body.map_err(fetch_error)?)
      .map_err(fetch_error)?
      .body_mut()
      .json()
  }

  fn search_shelf_page(
    &self,
    words: &str,
    filter: &str,
    read: fn(&Value) -> Option<FoundSong>,
    first_page: bool,
    continuation: Option<&SongSearchContinuation>,
  ) -> AppResult<(Vec<FoundSong>, Option<SongSearchContinuation>)> {
    if !first_page && continuation.is_none() {
      return Ok((Vec::new(), None));
    }

    let answer = self.search_response(words, filter, continuation)?;
    if first_page {
      return Ok((
        items(&answer).filter_map(read).collect(),
        search_shelves(&answer).find_map(shelf_continuation),
      ));
    }

    let (page, next) = if let Some(shelf) = answer.pointer("/continuationContents/musicShelfContinuation") {
      (shelf_rows(shelf), shelf_continuation(shelf))
    } else {
      let page = ["onResponseReceivedActions", "onResponseReceivedCommands", "onResponseReceivedEndpoints"]
        .into_iter()
        .flat_map(|key| rows(answer.get(key)))
        .find_map(|action| action.pointer("/appendContinuationItemsAction/continuationItems"));
      let page = rows(page);
      (page, row_continuation(page))
    };
    let found = page.iter().filter_map(|item| read(item.get("musicResponsiveListItemRenderer")?)).collect();
    Ok((found, next.filter(|next| Some(next) != continuation)))
  }
}

impl TagFinder for YoutubeMusic {
  fn source(&self) -> TagSource {
    TagSource::YoutubeMusic
  }

  fn find(&self, song_asked: &SongLookup<'_>) -> AppResult<Vec<TagMatch>> {
    let words = song_asked.words();
    let mut found: Vec<TagMatch> = self.search(&words, SONGS, song)?.into_iter().map(tag_match).collect();
    let answered = found.iter().any(|found| {
      answers_title(&found.title, song_asked.title)
        && song_asked.artists.iter().all(|artist| credits(&found.artists, artist))
    });
    if !answered {
      found.extend(self.search(&words, VIDEOS, video)?.into_iter().map(tag_match));
    }
    Ok(found)
  }
}

impl SongFinder for YoutubeMusic {
  fn find_playlists(&self, query: &str) -> AppResult<Vec<FoundPlaylist>> {
    self.search(query, PLAYLISTS, playlist)
  }

  fn find_songs(&self, query: &str) -> AppResult<SongFinds> {
    // the two shelves are asked at once, so the results take as long as the slower of them
    let (songs, videos) = std::thread::scope(|scope| {
      let videos = scope.spawn(|| self.search(query, VIDEOS, video));
      let songs = self.search(query, SONGS, song);
      (songs, videos.join().unwrap_or_else(|_| Ok(Vec::new())))
    });
    Ok(SongFinds {
      songs: songs?,
      videos: videos?,
    })
  }

  fn find_song_page(&self, query: &str, cursor: Option<SongSearchCursor>) -> AppResult<SongSearchPage> {
    let first_page = cursor.is_none();
    let songs_cursor = cursor.as_ref().and_then(|cursor| cursor.songs.as_ref());
    let videos_cursor = cursor.as_ref().and_then(|cursor| cursor.videos.as_ref());
    let (songs, videos) = std::thread::scope(|scope| {
      let videos = scope.spawn(|| self.search_shelf_page(query, VIDEOS, video, first_page, videos_cursor));
      let songs = self.search_shelf_page(query, SONGS, song, first_page, songs_cursor);
      (songs, videos.join().unwrap_or_else(|_| Err(fetch_error("YouTube Music search failed"))))
    });
    let (mut songs, next_songs) = songs?;
    let (videos, next_videos) = videos?;
    songs.extend(videos);
    let next = (next_songs.is_some() || next_videos.is_some()).then_some(SongSearchCursor {
      songs: next_songs,
      videos: next_videos,
    });
    Ok(SongSearchPage { songs, next })
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_clock_turns_into_milliseconds() {
    assert_eq!(clock_ms("5:53"), Some(353_000));
    assert_eq!(clock_ms("1:02:07"), Some(3_727_000));
    assert_eq!(clock_ms("36K plays"), None);
    assert_eq!(clock_ms("12"), None);
  }
}
