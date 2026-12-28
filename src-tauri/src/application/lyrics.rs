use crate::domain::tags::LyricVersion;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use super::downloads::now;
use super::error::{AppError, AppResult, Missing};
use super::playback::PlayerHandle;
use super::ports::{
  LibraryQueries, LyricsFind, LyricsFinder, LyricsQuery, LyricsRecord, LyricsState, LyricsStore, SongFiles,
};
use super::views::{LyricLine, LyricWord, LyricsMatch, LyricsOrigin, LyricsView, SearchLyrics, SongLyrics, Track};
use crate::domain::ids::TrackId;
use crate::domain::lyrics::{Lyrics, same_recording};

/// How long a song LRCLIB had no lyrics for is not asked about again.
const MISSING_RETRY_SECS: i64 = 24 * 60 * 60;

/// File lyrics and read-only previews from LRCLIB.
pub struct LyricsService {
  songs: Arc<dyn SongFiles>,
  finder: Arc<dyn LyricsFinder>,
  store: Arc<dyn LyricsStore>,
  queries: Arc<dyn LibraryQueries>,
  player: Arc<PlayerHandle>,
  /// Serializes storing a lookup result with invalidation after a tag edit.
  lookup_cache: Mutex<()>,
  /// Serializes manual saves.
  writing: Mutex<()>,
}

impl LyricsService {
  pub fn new(
    songs: Arc<dyn SongFiles>,
    finder: Arc<dyn LyricsFinder>,
    store: Arc<dyn LyricsStore>,
    queries: Arc<dyn LibraryQueries>,
    player: Arc<PlayerHandle>,
  ) -> Self {
    Self {
      songs,
      finder,
      store,
      queries,
      player,
      lookup_cache: Mutex::new(()),
      writing: Mutex::new(()),
    }
  }

  pub fn lyrics(&self, id: TrackId) -> AppResult<SongLyrics> {
    let track = self.track(id)?;
    let (id3_lyrics, versions) = self.songs.lyrics(Path::new(&track.path))?;
    let views = versions.iter().map(|v| view(&v.text, LyricsOrigin::File)).collect();
    let fallback = if versions.is_empty() { Some(self.preview(&track)?) } else { None };
    Ok(SongLyrics { id3_lyrics, versions, views, fallback })
  }

  fn preview(&self, track: &Track) -> AppResult<LyricsView> {
    let id = track.id;
    let lookup = query(track);
    let record = self
      .store
      .lyrics_record(id)?
      .filter(|record| same_recording(record.length_ms, track.duration_ms));

    match record {
      Some(LyricsRecord {
        state: LyricsState::Unwritten { text, origin },
        ..
      }) => return Ok(view(&text, origin)),
      Some(LyricsRecord {
        state: LyricsState::Instrumental,
        ..
      }) => return Ok(LyricsView::Instrumental),
      Some(LyricsRecord {
        state: LyricsState::Missing,
        checked_at,
        ..
      }) if now() - checked_at < MISSING_RETRY_SECS => return Ok(LyricsView::Missing),
      _ => {}
    }

    let found = self.finder.find(&lookup)?;
    let length_ms = found.as_ref().map_or(track.duration_ms, |found| found.length_ms);
    let find = found.map_or(LyricsFind::Missing, |found| found.find);
    // Tags can change while the provider is responding. Keep that old response out of the cache.
    let _cache = self.lookup_cache.lock().unwrap_or_else(PoisonError::into_inner);
    if !matches!(find, LyricsFind::Text { .. }) && query(&self.track(id)?) == lookup
      && !matches!(self.store.lyrics_record(id)?.map(|r| r.state), Some(LyricsState::Unwritten { .. }))
    {
      self.store.save_lyrics_record(
        id,
        &LyricsRecord {
          state: find.clone().into(),
          length_ms,
          checked_at: now(),
        },
      )?;
    }
    Ok(match find {
      LyricsFind::Text { text, origin } => view(&text, origin),
      LyricsFind::Instrumental => LyricsView::Instrumental,
      LyricsFind::Missing => LyricsView::Missing,
    })
  }

  pub fn forget_edited_lyrics(&self, id: TrackId) -> AppResult<()> {
    let _cache = self.lookup_cache.lock().unwrap_or_else(PoisonError::into_inner);
    if matches!(self.store.lyrics_record(id)?.map(|r| r.state), Some(LyricsState::Unwritten { .. })) {
      return Ok(());
    }
    self.store.forget_lyrics(id)
  }

  pub fn refresh_missing_after_tag_edit(&self, before: &[Track], after: &[Track]) -> AppResult<()> {
    let before: HashMap<_, _> = before.iter().map(|track| (track.id, query(track))).collect();
    let _cache = self.lookup_cache.lock().unwrap_or_else(PoisonError::into_inner);
    for track in after {
      if before.get(&track.id).is_some_and(|old| *old != query(track)) {
        self.store.forget_missing_lyrics(track.id)?;
      }
    }
    Ok(())
  }

  /// Lyrics available in the library, including finds still waiting to be written to a song file.
  pub fn search_lyrics(&self) -> AppResult<Vec<SearchLyrics>> {
    let tracks = self.queries.tracks()?;
    let mut unwritten: HashMap<_, _> = self
      .store
      .unwritten_lyrics()?
      .into_iter()
      .map(|song| (song.track, song))
      .collect();
    Ok(tracks
      .into_iter()
      .filter_map(|track| {
        let (_, versions) = self.songs.lyrics(Path::new(&track.path)).ok()?;
        let pending = unwritten.remove(&track.id).filter(|song| same_recording(song.length_ms, track.duration_ms));
        let text = versions.into_iter().map(|v| v.text).chain(pending.map(|s| s.text))
          .filter_map(|text| Lyrics::parse(&text)).map(|lyrics| match lyrics {
            Lyrics::Plain(text) => text,
            Lyrics::Synced(lines) => lines.into_iter().map(|line| line.text).collect::<Vec<_>>().join("\n"),
          }).collect::<Vec<_>>().join("\n");
        if text.is_empty() { return None; }
        Some(SearchLyrics { track_id: track.id, text })
      })
      .collect())
  }

  /// Browse alternatives without updating the automatic lookup cache or the song file.
  pub fn matches(&self, id: TrackId) -> AppResult<Vec<LyricsMatch>> {
    let track = self.track(id)?;
    let mut matches = self.finder.matches(&query(&track))?;
    matches.sort_by_key(|item| item.duration_ms.map_or(u32::MAX, |ms| ms.abs_diff(track.duration_ms)));
    Ok(matches)
  }

  /// What LRCLIB has for a song whose file holds lyrics of its own, when its words or timing differ from the file's.
  pub fn lrclib_lyrics(&self, id: TrackId) -> AppResult<Option<LyricsView>> {
    let track = self.track(id)?;
    let (_, own) = self.songs.lyrics(Path::new(&track.path))?;
    if let Some(LyricsRecord { state: LyricsState::Unwritten { text, origin }, length_ms, .. }) = self.store.lyrics_record(id)?
      && same_recording(length_ms, track.duration_ms) {
      return Ok(Some(view(&text, origin)));
    }
    let found = self.finder.find(&query(&track))?;
    Ok(match found.map(|found| found.find) {
      Some(LyricsFind::Text { text, origin }) if own.iter().all(|v| Lyrics::parse(&text) != Lyrics::parse(&v.text)) => {
        Some(view(&text, origin))
      }
      _ => None,
    })
  }

  pub fn languages(&self, artist: &str, except: TrackId) -> AppResult<Vec<String>> {
    let mut counts = HashMap::new();
    for track in self.queries.tracks()? {
      if track.id == except || !track.artists.first().is_some_and(|a| a.name == artist) { continue; }
      if let Ok((true, versions)) = self.songs.lyrics(Path::new(&track.path)) {
        for version in versions { *counts.entry(version.language).or_insert(0usize) += 1; }
      }
    }
    let mut languages: Vec<_> = counts.into_iter().collect();
    languages.sort_by_key(|(_, count)| std::cmp::Reverse(*count));
    Ok(languages.into_iter().map(|(lang, _)| lang).collect())
  }

  pub fn save(&self, id: TrackId, expected: &[LyricVersion], versions: &[LyricVersion]) -> AppResult<()> {
    let track = self.track(id)?;
    let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
    self.player.while_released(vec![track.path.clone()], || {
      let written = self.songs.write_lyrics(Path::new(&track.path), expected, versions);
      (written, self.queries.tracks_by_ids(&[id]).unwrap_or_default())
    })?;
    self.store.forget_lyrics(id)
  }

  fn track(&self, id: TrackId) -> AppResult<Track> {
    self
      .queries
      .tracks_by_ids(&[id])?
      .into_iter()
      .next()
      .ok_or(AppError::NotFound(Missing::Track(id)))
  }
}

/// What the song is looked up on LRCLIB by.
fn query(track: &Track) -> LyricsQuery<'_> {
  LyricsQuery {
    title: &track.title,
    // sites file a song under its main artist, the guests going into the title
    artist: track.artists.first().map(|artist| artist.name.as_str()),
    album: track.album.as_deref(),
    duration_ms: track.duration_ms,
  }
}

fn view(text: &str, origin: LyricsOrigin) -> LyricsView {
  match Lyrics::parse(text) {
    Some(Lyrics::Synced(lines)) => LyricsView::Synced {
      text: text.to_owned(),
      lines: lines
        .into_iter()
        .map(|line| LyricLine {
          start_ms: line.start_ms,
          text: line.text,
          words: line
            .words
            .into_iter()
            .map(|word| LyricWord {
              start_ms: word.start_ms,
              text: word.text,
            })
            .collect(),
        })
        .collect(),
      origin,
    },
    Some(Lyrics::Plain(text)) => LyricsView::Plain { text, origin },
    None => LyricsView::Missing,
  }
}
