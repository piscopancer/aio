use crate::domain::tags::LyricVersion;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use specta::Type;

use super::error::{AppError, AppResult, Missing};
use super::lyrics::LyricsService;
use super::playback::{PlayerCommand, PlayerHandle};
use super::ports::{AlbumShare, AudioFiles, CoverChange, LibraryQueries, Notifier, SongFiles, TrackIndex};
use super::views::{Album, Artist, Presence, Track, TrackFileInfo, TrackTags};
use crate::domain::artists::{ArtistRename, Artists};
use crate::domain::chapters::{Chapters, TrackChapter};
use crate::domain::ids::{AlbumId, ArtistId, TrackId};
use crate::domain::playback::PlaybackContext;
use crate::domain::tags::{
  AlbumMove, AlbumTags, ReleaseType, SongTags, TagError, album_move, is_placeholder, own_album_artists,
};

/// The tags the edit dialog sends for one song; blank text, empty lists and missing numbers clear those tags.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackEdit {
  pub title: String,
  /// The credited artists in order, the main one first.
  pub artists: Vec<String>,
  /// Whose the album is when that is not the main artist alone, as on compilations and joint albums; it goes to
  /// every song of the album.
  pub album_artists: Vec<String>,
  pub album: Option<String>,
  /// Selecting an album in the tag editor changes where this song goes, without recrediting its source album.
  #[serde(default)]
  pub keep_source_album: bool,
  pub year: Option<u16>,
  pub release_type: Option<ReleaseType>,
  pub track_no: Option<u32>,
  pub disc_no: Option<u32>,
  pub genres: Vec<String>,
  pub composers: Vec<String>,
  pub lyricists: Vec<String>,
  pub comment: Option<String>,
  /// Blank clears them, and the song's lyrics are then looked up online like those of any song without.
  pub lyrics: Vec<LyricVersion>,
  pub cover: CoverChange,
}

#[derive(Debug, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AlbumEdit {
  pub title: String,
  pub artists: Vec<String>,
  pub year: Option<u16>,
  pub release_type: Option<ReleaseType>,
  pub cover: CoverChange,
  pub merge_into: Option<AlbumId>,
}

#[derive(Debug, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AlbumEditOutcome {
  Saved { id: AlbumId },
  NeedsMerge { album: Album },
}

#[derive(Debug, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArtistEdit {
  pub name: String,
  pub cover: CoverChange,
  pub merge_into: Option<ArtistId>,
}

#[derive(Debug, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ArtistEditOutcome {
  Saved { id: ArtistId },
  NeedsMerge { artist: Artist },
}

#[derive(Serialize, Type)]
pub struct ArtistWriters {
  pub composers: Vec<String>,
  pub lyricists: Vec<String>,
}

/// Reading and editing the tags of songs, keeping every song of an album on that album's artists, cover, year and
/// release type.
pub struct TagService {
  songs: Arc<dyn SongFiles>,
  files: Arc<dyn AudioFiles>,
  index: Arc<dyn TrackIndex>,
  queries: Arc<dyn LibraryQueries>,
  lyrics: Arc<LyricsService>,
  player: Arc<PlayerHandle>,
  notifier: Arc<dyn Notifier>,
  writing: Mutex<()>,
}

/// The files one edit rewrites: the song with all its tags, and the other songs of its album with the album's part.
struct Rewrite {
  tags: SongTags,
  cover: CoverChange,
  /// Whether the siblings take the song's album artists too, as when the album changes hands.
  rehomed: bool,
  siblings: Vec<(TrackId, String)>,
}

impl TagService {
  pub fn new(
    songs: Arc<dyn SongFiles>,
    files: Arc<dyn AudioFiles>,
    index: Arc<dyn TrackIndex>,
    queries: Arc<dyn LibraryQueries>,
    lyrics: Arc<LyricsService>,
    player: Arc<PlayerHandle>,
    notifier: Arc<dyn Notifier>,
  ) -> Self {
    Self {
      songs,
      files,
      index,
      queries,
      lyrics,
      player,
      notifier,
      writing: Mutex::new(()),
    }
  }

  pub fn artist_writers(&self, artist: &str, exclude: TrackId) -> AppResult<ArtistWriters> {
    fn ranked(counts: HashMap<String, usize>) -> Vec<String> {
      let mut names: Vec<_> = counts.into_iter().collect();
      names.sort_unstable_by(|(a, x), (b, y)| y.cmp(x).then_with(|| a.cmp(b)));
      names.into_iter().map(|(name, _)| name).collect()
    }

    let mut composers = HashMap::new();
    let mut lyricists = HashMap::new();
    for track in self.queries.tracks()? {
      if track.id == exclude || !track.artists.iter().any(|a| a.name == artist) {
        continue;
      }
      let Ok(tags) = self.songs.tags(Path::new(&track.path)) else { continue };
      for (counts, names) in [(&mut composers, tags.composers), (&mut lyricists, tags.lyricists)] {
        for name in names {
          *counts.entry(name).or_default() += 1;
        }
      }
    }
    Ok(ArtistWriters { composers: ranked(composers), lyricists: ranked(lyricists) })
  }

  /// The song's tags as its file holds them, with the year and release type of its album, which all its songs share.
  pub fn tags(&self, id: TrackId) -> AppResult<TrackTags> {
    let track = self.track(id)?;
    let tags = self.songs.tags(Path::new(&track.path))?;
    let Some(album_id) = track.album_id else {
      return Ok(tags);
    };
    let album = self.queries.album(album_id)?.album;
    Ok(TrackTags {
      year: album_year(&album).or(tags.year),
      release_type: album.release_type.or(tags.release_type),
      ..tags
    })
  }

  pub fn file_info(&self, id: TrackId) -> AppResult<TrackFileInfo> {
    let track = self.track(id)?;
    self.songs.file_info(Path::new(&track.path))
  }

  pub fn chapters(&self, id: TrackId) -> AppResult<Option<Vec<TrackChapter>>> {
    let track = self.track(id)?;
    self.songs.chapters(Path::new(&track.path))
  }

  pub fn chapter_preview_file(&self, id: TrackId) -> AppResult<String> {
    let track = self.track(id)?;
    if track.presence != Presence::Present || self.files.file(Path::new(&track.path)).is_none() {
      return Err(AppError::NotFound(Missing::TrackFile(track.path)));
    }
    Ok(track.path)
  }

  pub fn edit_chapters(&self, id: TrackId, entries: Vec<TrackChapter>) -> AppResult<()> {
    let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
    let track = self.track(id)?;
    let chapters = Chapters::new(entries, track.duration_ms)?;
    self.player.while_released(vec![track.path.clone()], || {
      let outcome = self.songs.write_chapters(Path::new(&track.path), &chapters);
      (outcome, vec![track])
    })
  }

  /// Writes the edited tags into the song's file and shares album changes with the other songs of its destination.
  pub fn edit(&self, id: TrackId, edit: TrackEdit) -> AppResult<()> {
    let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
    let track = self.track(id)?;
    let before = self.songs.tags(Path::new(&track.path))?;
    let tags = SongTags::edited(
      &edit.title,
      // no artists clears the tag, and the song is credited to nobody
      (!edit.artists.is_empty())
        .then(|| Artists::new(&edit.artists))
        .transpose()?,
      edit.album.as_deref(),
      edit.year,
    )?
    .numbered(edit.track_no, edit.disc_no)?
    .with_genres(&edit.genres)
    .with_writers(&edit.composers, &edit.lyricists)
    .with_comment(edit.comment.as_deref())
    .with_lyrics(edit.lyrics)
    .with_album_artists(Artists::new(&edit.album_artists).ok())
    .with_release_type(edit.release_type);
    let owners_before = Artists::new(&before.album_artists).ok();
    let can_rehome_album = !edit.keep_source_album
      && tags.album_artists() != own_album_artists(owners_before.as_ref(), before.artists.first().map(String::as_str));
    let lyrics_edited = tags.lyrics() != before.lyrics.as_slice();
    let plan = self.plan(&track, tags, edit.cover, can_rehome_album)?;

    let (ids, paths): (Vec<_>, Vec<_>) = std::iter::once((id, track.path.clone()))
      .chain(plan.siblings.iter().cloned())
      .unzip();
    let result = self.player.while_released(paths.clone(), || {
      let written = self.write(&paths, &plan);
      let fresh = self.queries.tracks_by_ids(&ids).unwrap_or_default();
      let refreshed = self.lyrics.refresh_missing_after_tag_edit(std::slice::from_ref(&track), &fresh);
      (written.and(refreshed), fresh)
    });
    if result.is_ok() && lyrics_edited {
      // whatever was found online before no longer stands, nor may it be written over the new words
      self.lyrics.forget_edited_lyrics(id)?;
    }
    self.notifier.library_changed();
    result
  }

  pub fn rename_genre(&self, name: &str, new_name: &str) -> AppResult<()> {
    let new_name = genre_name(new_name)?;
    if name == new_name {
      return Ok(());
    }

    let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
    let files = self.queries.genre_files(name)?;
    if files.is_empty() {
      return Ok(());
    }
    let paths = files.iter().map(|(_, path)| path.clone()).collect();
    let result = self.player.while_released(paths, || {
      let mut changed = Vec::new();
      let mut failures = 0;
      let mut first_error = None;
      for (id, path) in files {
        match self.songs.rename_genre(Path::new(&path), name, new_name) {
          Ok(genres) => changed.push((id, genres)),
          Err(error) => {
            failures += 1;
            first_error.get_or_insert(error);
          }
        }
      }
      let indexed = self.index.retag_genres(&changed);
      let result = indexed.and_then(|()| match first_error {
        Some(error) => Err(AppError::SongFile(format!(
          "Could not rename the genre in {failures} audio file(s). {error}"
        ))),
        None => Ok(()),
      });
      (result, Vec::new())
    });
    self.notifier.library_changed();
    result
  }

  pub fn add_to_genre(&self, name: &str, mut ids: Vec<TrackId>) -> AppResult<()> {
    let name = genre_name(name)?;
    let mut seen = HashSet::new();
    ids.retain(|id| seen.insert(*id));
    if ids.is_empty() {
      return Ok(());
    }

    let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
    let tracks = self.queries.tracks_by_ids(&ids)?;
    if tracks.len() != ids.len() {
      let found: HashSet<_> = tracks.iter().map(|track| track.id).collect();
      if let Some(id) = ids.into_iter().find(|id| !found.contains(id)) {
        return Err(AppError::NotFound(Missing::Track(id)));
      }
    }

    let paths = tracks.iter().map(|track| track.path.clone()).collect();
    let result = self.player.while_released(paths, || {
      let mut changed = Vec::new();
      let mut first_error = None;
      for track in tracks {
        match self.songs.add_genre(Path::new(&track.path), name) {
          Ok(genres) => changed.push((track.id, genres)),
          Err(error) => {
            first_error.get_or_insert(error);
          }
        }
      }
      let indexed = self.index.retag_genres(&changed);
      (indexed.and_then(|()| first_error.map_or(Ok(()), Err)), Vec::new())
    });
    self.notifier.library_changed();
    result
  }

  pub fn edit_album(&self, id: AlbumId, edit: AlbumEdit) -> AppResult<AlbumEditOutcome> {
    let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
    let source = self.queries.album(id)?.album;
    let tags = AlbumTags::edited(&edit.title, &edit.artists, !source.artists.is_empty(), edit.year, edit.release_type)?;
    let target = self.index.album_edit_target(id, &tags)?;
    if let Some(target) = target.filter(|target| Some(*target) != edit.merge_into) {
      return Ok(AlbumEditOutcome::NeedsMerge {
        album: self.queries.album(target)?.album,
      });
    }
    if let Some(confirmed) = edit.merge_into && target.is_none() {
      return Err(AppError::NotFound(Missing::Album(confirmed)));
    }

    let cover = match edit.cover {
      CoverChange::Keep if target.is_some() => album_cover(&source),
      cover => cover,
    };
    if tags.title() == source.title
      && owned_by(&source, tags.artist_names())
      && tags.year() == album_year(&source)
      && tags.release_type() == source.release_type
      && cover == CoverChange::Keep
    {
      return Ok(AlbumEditOutcome::Saved { id });
    }

    let (ids, paths): (Vec<_>, Vec<_>) = self.index.album_edit_files(id, target)?.into_iter().unzip();
    let previous = self.queries.tracks_by_ids(&ids)?;
    let track_tags = tags.for_tracks(album_year(&source), source.release_type, target.is_some());
    self.player.while_released(paths.clone(), || {
      let written = self.songs.write_album_details(&paths, &track_tags, &cover, &mut |files| {
        self.index.retag_album(id, target, &tags, &cover, files)
      });
      let fresh = self.queries.tracks_by_ids(&ids).unwrap_or_default();
      let refreshed = self.lyrics.refresh_missing_after_tag_edit(&previous, &fresh);
      (written.and(refreshed), fresh)
    })?;
    if let Some(target) = target {
      self.player.send(PlayerCommand::ContextMerged {
        source: PlaybackContext::Album { id },
        target: PlaybackContext::Album { id: target },
      });
    }
    Ok(AlbumEditOutcome::Saved { id: target.unwrap_or(id) })
  }

  pub fn edit_artist(&self, id: ArtistId, edit: ArtistEdit) -> AppResult<ArtistEditOutcome> {
    let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
    let source = self.queries.artist(id)?.artist;
    let requested = ArtistRename::new(&source.name, &edit.name)?;
    let target = self
      .index
      .artist_edit_target(id, requested.after())?
      .map(|target| self.queries.artist(target).map(|detail| detail.artist))
      .transpose()?;
    let target_id = target.as_ref().map(|artist| artist.id);
    if let Some(artist) = target.as_ref().filter(|artist| Some(artist.id) != edit.merge_into) {
      return Ok(ArtistEditOutcome::NeedsMerge { artist: artist.clone() });
    }
    if let Some(confirmed) = edit.merge_into && target_id.is_none() {
      return Err(AppError::NotFound(Missing::Artist(confirmed)));
    }

    let name = target.as_ref().map_or(requested.after(), |artist| artist.name.as_str());
    let rename = ArtistRename::new(&source.name, name)?;
    if !rename.changed() {
      self.index.retag_artist(id, target_id, &rename, &edit.cover, None)?;
      return Ok(ArtistEditOutcome::Saved { id });
    }

    let (ids, paths): (Vec<_>, Vec<_>) = self.index.artist_edit_files(id)?.into_iter().unzip();
    let previous = self.queries.tracks_by_ids(&ids)?;
    let mut albums = Vec::new();
    self.player.while_released(paths.clone(), || {
      let written = self.songs.write_artist_credits(&paths, &rename, &mut |files| {
        albums = self.index.retag_artist(id, target_id, &rename, &edit.cover, Some(files))?;
        Ok(())
      });
      let fresh = self.queries.tracks_by_ids(&ids).unwrap_or_default();
      if written.is_ok() && let Err(error) = self.lyrics.refresh_missing_after_tag_edit(&previous, &fresh) {
        eprintln!("could not refresh lyrics after changing artist {}: {error}", id.0);
      }
      (written, fresh)
    })?;
    for (source, target) in albums {
      self.player.send(PlayerCommand::ContextMerged {
        source: PlaybackContext::Album { id: source },
        target: PlaybackContext::Album { id: target },
      });
    }
    if let Some(target) = target_id {
      self.player.send(PlayerCommand::ContextMerged {
        source: PlaybackContext::Artist { id },
        target: PlaybackContext::Artist { id: target },
      });
    }
    Ok(ArtistEditOutcome::Saved { id: target_id.unwrap_or(id) })
  }

  fn plan(&self, track: &Track, tags: SongTags, cover: CoverChange, can_rehome_album: bool) -> AppResult<Rewrite> {
    // a song on no album shares its art with no other song
    let Some((title, owners)) = tags.album_key() else {
      return Ok(Rewrite {
        tags,
        cover,
        rehomed: false,
        siblings: Vec::new(),
      });
    };
    let albums = self.queries.albums()?;
    // new album artists under the same album title hand the whole album over, as a new cover goes to all its songs
    let rehomed = albums.iter().find(|album| {
      can_rehome_album && Some(album.id) == track.album_id && album.title == title && !owned_by(album, owners)
    });
    let target = rehomed.or_else(|| {
      albums
        .iter()
        .find(|album| album.title == title && owned_by(album, owners))
    });
    let plan = match (album_move(track.album_id, target.map(|album| Some(album.id))), target) {
      (AlbumMove::Joins(_) | AlbumMove::Stays, Some(album)) => {
        let art_changed =
          cover != CoverChange::Keep || tags.year() != album_year(album) || tags.release_type() != album.release_type;
        let siblings = if art_changed || rehomed.is_some() {
          self
            .index
            .album_edit_files(album.id, None)?
            .into_iter()
            .filter(|(id, _)| *id != track.id)
            .collect()
        } else {
          Vec::new()
        };
        let cover = match cover {
          CoverChange::Keep => album_cover(album),
          cover => cover,
        };
        Rewrite {
          tags,
          cover,
          rehomed: rehomed.is_some(),
          siblings,
        }
      }
      _ => Rewrite {
        tags,
        cover,
        rehomed: false,
        siblings: Vec::new(),
      },
    };
    Ok(plan)
  }

  fn write(&self, paths: &[String], plan: &Rewrite) -> AppResult<()> {
    if plan.siblings.is_empty() {
      let written = self.songs.write_song(Path::new(&paths[0]), &plan.tags, &plan.cover);
      return written.and(self.reindex(paths));
    }

    let share = AlbumShare {
      year: plan.tags.year(),
      release_type: plan.tags.release_type(),
      // the siblings get the owners by name even where this song needs no tag, being its main artist, as theirs differ
      owners: plan.rehomed.then(|| plan.tags.album_owners()),
      cover: &plan.cover,
    };
    self.songs.write_song_and_album_art(paths, &plan.tags, &share, &mut |files| {
      let scanned = files
        .iter()
        .map(|file| {
          self
            .files
            .read(file)
            .ok_or_else(|| AppError::NotFound(Missing::TrackFile(file.path.clone())))
        })
        .collect::<AppResult<Vec<_>>>()?;
      self.index.retag_tracks(&scanned)
    })
  }

  fn reindex(&self, paths: &[String]) -> AppResult<()> {
    let scanned: Vec<_> = paths
      .iter()
      .filter_map(|path| self.files.file(Path::new(path)))
      .filter_map(|file| self.files.read(&file))
      .collect();
    self.index.retag_tracks(&scanned)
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

fn genre_name(name: &str) -> AppResult<&str> {
  let name = name.trim();
  if name.is_empty() || name.contains([';', '\0']) || is_placeholder(name) {
    return Err(TagError::GenreNameInvalid.into());
  }
  Ok(name)
}

/// Whether the album is filed under exactly these artists, in this order.
fn owned_by(album: &Album, owners: &[String]) -> bool {
  album
    .artists
    .iter()
    .map(|artist| artist.name.as_str())
    .eq(owners.iter().map(String::as_str))
}

fn album_year(album: &Album) -> Option<u16> {
  album.year.and_then(|year| u16::try_from(year).ok())
}

/// The album's cover as a change that puts it into a file, or takes any other picture out when it has none.
fn album_cover(album: &Album) -> CoverChange {
  album
    .cover
    .clone()
    .map_or(CoverChange::Remove, |path| CoverChange::Set { path })
}
