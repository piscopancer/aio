//! Tags of a song file and who owns them: a song owns its title, artists, numbers, genres, writers and comment, while
//! the album artists, the cover, the year and the release type belong to its album, so every song of one album
//! carries the same ones.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::artists::{Artists, distinct};

/// Words that rippers and players write into a tag they know nothing about, such as `Неизв. исполнитель` in the
/// album artist of a ripped CD, compared in lower case.
const PLACEHOLDERS: [&str; 10] = [
  "unknown",
  "unknown artist",
  "unknown album",
  "unknown genre",
  "неизвестно",
  "неизв. исполнитель",
  "неизвестный исполнитель",
  "неизв. альбом",
  "неизвестный альбом",
  "неизвестный жанр",
];

/// Whether a tag holds a placeholder instead of a value; such a tag counts as empty, so that a song is not filed
/// under an artist or album named `Unknown`.
pub fn is_placeholder(value: &str) -> bool {
  PLACEHOLDERS.contains(&value.trim().to_lowercase().as_str())
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TagError {
  #[error("the song needs a title")]
  TitleEmpty,
  #[error("the song needs an artist")]
  ArtistEmpty,
  #[error("enter one valid genre name without semicolons")]
  GenreNameInvalid,
  #[error("a year has four digits")]
  YearInvalid,
  #[error("track and disc numbers go from 1 to {max}")]
  NumberInvalid { max: u32 },
}

/// A title that can identify an album when its file tags are read again.
fn album_title(value: &str) -> Result<&str, TagError> {
  let title = value.trim();
  if title.is_empty() || title.contains('\0') || is_placeholder(title) {
    return Err(TagError::TitleEmpty);
  }
  Ok(title)
}

/// Tags shared by every track of an album, including the title and ordered credit that identify it.
#[derive(Debug, PartialEq, Eq)]
pub struct AlbumTags<'a> {
  title: &'a str,
  artists: Option<Artists>,
  year: Option<u16>,
  release_type: Option<ReleaseType>,
}

/// Album tags to write to its tracks. An outer `None` leaves the track's current value in place.
pub struct AlbumTrackTags<'a> {
  pub album: &'a AlbumTags<'a>,
  pub year: Option<Option<u16>>,
  pub release_type: Option<Option<ReleaseType>>,
}

impl<'a> AlbumTags<'a> {
  pub fn edited(
    title: &'a str,
    artists: &[String],
    had_artists: bool,
    year: Option<u16>,
    release_type: Option<ReleaseType>,
  ) -> Result<Self, TagError> {
    let title = album_title(title)?;
    let artists = if artists.is_empty() && !had_artists {
      None
    } else {
      if artists.iter().any(|name| name.contains('\0') || is_placeholder(name)) {
        return Err(TagError::ArtistEmpty);
      }
      Some(Artists::new(artists)?)
    };
    validate_year(year)?;
    Ok(Self {
      title,
      artists,
      year,
      release_type,
    })
  }

  pub fn title(&self) -> &str {
    self.title
  }

  pub fn artists(&self) -> Option<&Artists> {
    self.artists.as_ref()
  }

  pub fn artist_names(&self) -> &[String] {
    self.artists().map_or(&[], Artists::names)
  }

  pub fn year(&self) -> Option<u16> {
    self.year
  }

  pub fn release_type(&self) -> Option<ReleaseType> {
    self.release_type
  }

  pub fn for_tracks(
    &self,
    previous_year: Option<u16>,
    previous_type: Option<ReleaseType>,
    merging: bool,
  ) -> AlbumTrackTags<'_> {
    AlbumTrackTags {
      album: self,
      year: (merging || self.year != previous_year).then_some(self.year),
      release_type: (merging || self.release_type != previous_type).then_some(self.release_type),
    }
  }
}

fn validate_year(year: Option<u16>) -> Result<(), TagError> {
  if year.is_some_and(|year| !(1000..=9999).contains(&year)) {
    return Err(TagError::YearInvalid);
  }
  Ok(())
}

/// What kind of release an album is, as MusicBrainz sorts them; the artist page lists albums apart from singles and
/// EPs by it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ReleaseType {
  Album,
  Single,
  Ep,
}

impl ReleaseType {
  pub const ALL: [Self; 3] = [Self::Album, Self::Single, Self::Ep];

  /// The word MusicBrainz and the taggers that follow it write into a file, which the library stores as well.
  pub fn tag(self) -> &'static str {
    match self {
      Self::Album => "album",
      Self::Single => "single",
      Self::Ep => "ep",
    }
  }

  /// The type one value of the tag names, in any case; secondary types such as `compilation` name none.
  pub fn parse(value: &str) -> Option<Self> {
    let value = value.trim().to_lowercase();
    Self::ALL.into_iter().find(|kind| kind.tag() == value)
  }
}

/// Tags written into a song file; blank text means no tag, and a song without a title or artist is listed under its
/// file name and credited to nobody.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SongTags {
  title: Option<String>,
  artists: Option<Artists>,
  album_artists: Option<Artists>,
  album: Option<String>,
  year: Option<u16>,
  release_type: Option<ReleaseType>,
  track_no: Option<u32>,
  disc_no: Option<u32>,
  genres: Vec<String>,
  composers: Vec<String>,
  lyricists: Vec<String>,
  comment: Option<String>,
  /// The words of the song, plain or timed as LRC.
  lyrics: Vec<LyricVersion>,
}

/// Trimmed text, or nothing when it is blank.
fn text(value: Option<&str>) -> Option<String> {
  value.map(str::trim).filter(|v| !v.is_empty()).map(str::to_owned)
}

impl SongTags {
  /// Highest track or disc number a song can carry.
  pub const MAX_NUMBER: u32 = 999;

  /// Tags of a new song, which needs a title and can leave the artist credit empty.
  pub fn new(
    title: &str,
    artists: impl Into<Option<Artists>>,
    album: Option<&str>,
    year: Option<u16>,
  ) -> Result<Self, TagError> {
    let tags = Self::edited(title, artists.into(), album, year)?;
    if tags.title.is_none() {
      return Err(TagError::TitleEmpty);
    }
    Ok(tags)
  }

  /// Tags as the user edits them, where the title and the artists may be left blank to clear them.
  pub fn edited(
    title: &str,
    artists: Option<Artists>,
    album: Option<&str>,
    year: Option<u16>,
  ) -> Result<Self, TagError> {
    validate_year(year)?;
    Ok(Self {
      title: text(Some(title)),
      artists,
      album_artists: None,
      album: text(album),
      year,
      release_type: None,
      track_no: None,
      disc_no: None,
      genres: Vec::new(),
      composers: Vec::new(),
      lyricists: Vec::new(),
      comment: None,
      lyrics: Vec::new(),
    })
  }

  /// The same tags with the song's place on its album.
  pub fn numbered(self, track_no: Option<u32>, disc_no: Option<u32>) -> Result<Self, TagError> {
    let valid = |n: Option<u32>| n.is_none_or(|n| (1..=Self::MAX_NUMBER).contains(&n));
    if !valid(track_no) || !valid(disc_no) {
      return Err(TagError::NumberInvalid { max: Self::MAX_NUMBER });
    }
    Ok(Self {
      track_no,
      disc_no,
      ..self
    })
  }

  pub fn with_genres<S: AsRef<str>>(self, genres: impl IntoIterator<Item = S>) -> Self {
    Self {
      genres: distinct(genres),
      ..self
    }
  }

  /// The same tags with the people who wrote the music and the words.
  pub fn with_writers<S: AsRef<str>>(
    self,
    composers: impl IntoIterator<Item = S>,
    lyricists: impl IntoIterator<Item = S>,
  ) -> Self {
    Self {
      composers: distinct(composers),
      lyricists: distinct(lyricists),
      ..self
    }
  }

  pub fn with_comment(self, comment: Option<&str>) -> Self {
    Self {
      comment: text(comment),
      ..self
    }
  }

  pub fn with_lyrics(self, lyrics: Vec<LyricVersion>) -> Self {
    Self {
      lyrics: lyrics.into_iter().filter(|v| !v.text.trim().is_empty()).collect(),
      ..self
    }
  }

  /// The same tags with album artists other than the song's main artist alone, as compilations and joint albums
  /// have.
  pub fn with_album_artists(self, album_artists: Option<Artists>) -> Self {
    let album_artists = own_album_artists(album_artists.as_ref(), self.main_artist()).cloned();
    Self { album_artists, ..self }
  }

  /// The same tags with the album's release type, which every song of the album shares.
  pub fn with_release_type(self, release_type: Option<ReleaseType>) -> Self {
    Self { release_type, ..self }
  }

  pub fn title(&self) -> Option<&str> {
    self.title.as_deref()
  }

  pub fn artists(&self) -> Option<&Artists> {
    self.artists.as_ref()
  }

  /// The artist the library lists the song under: the first credited one, if any.
  pub fn main_artist(&self) -> Option<&str> {
    self.artists.as_ref().map(Artists::main)
  }

  /// The album artists, written only when they are not the main artist alone.
  pub fn album_artists(&self) -> Option<&Artists> {
    self.album_artists.as_ref()
  }

  pub fn album(&self) -> Option<&str> {
    self.album.as_deref()
  }

  pub fn year(&self) -> Option<u16> {
    self.year
  }

  pub fn release_type(&self) -> Option<ReleaseType> {
    self.release_type
  }

  pub fn track_no(&self) -> Option<u32> {
    self.track_no
  }

  pub fn disc_no(&self) -> Option<u32> {
    self.disc_no
  }

  pub fn genres(&self) -> &[String] {
    &self.genres
  }

  pub fn composers(&self) -> &[String] {
    &self.composers
  }

  pub fn lyricists(&self) -> &[String] {
    &self.lyricists
  }

  pub fn comment(&self) -> Option<&str> {
    self.comment.as_deref()
  }

  pub fn lyrics(&self) -> &[LyricVersion] {
    &self.lyrics
  }

  /// Whose the song's album is: its album artists, or else its main artist; nobody's when it names no artist.
  pub fn album_owners(&self) -> &[String] {
    match (&self.album_artists, &self.artists) {
      (Some(owners), _) => owners.names(),
      (None, Some(artists)) => &artists.names()[..1],
      (None, None) => &[],
    }
  }

  /// Title and artists of the album the library files the song under, the pair that identifies an album; a song
  /// that names no album is on none.
  pub fn album_key(&self) -> Option<(&str, &[String])> {
    Some((self.album()?, self.album_owners()))
  }

  /// "Artists - Title", or the title alone when no artist is credited, with the characters Windows forbids in file
  /// names replaced.
  pub fn file_stem(&self) -> String {
    const MAX_CHARS: usize = 150;
    let title = self.title().unwrap_or_default();
    let raw = match &self.artists {
      Some(artists) => format!("{} - {title}", artists.credit()),
      None => title.to_owned(),
    };
    let cleaned: String = raw
      .chars()
      .map(|c| {
        if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
          '_'
        } else {
          c
        }
      })
      .take(MAX_CHARS)
      .collect();
    cleaned.trim_end_matches(['.', ' ']).to_owned()
  }
}

/// The album artists a song names apart from its main artist `main`: the main artist alone names none.
pub fn own_album_artists<'a>(album_artists: Option<&'a Artists>, main: Option<&str>) -> Option<&'a Artists> {
  album_artists.filter(|owners| !(owners.names().len() == 1 && Some(owners.main()) == main))
}

/// Where an edited song ends up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlbumMove<A> {
  /// It stays on its album.
  Stays,
  /// It moves onto another album that exists.
  Joins(A),
  /// It starts an album of its own, keeping the cover and year it was given.
  Starts,
}

/// The move of a song from album `current` to the album its new tags name, `existing` when the library has one.
pub fn album_move<A: PartialEq>(current: A, existing: Option<A>) -> AlbumMove<A> {
  match existing {
    Some(album) if album == current => AlbumMove::Stays,
    Some(album) => AlbumMove::Joins(album),
    None => AlbumMove::Starts,
  }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct LyricVersion {
  pub language: String,
  pub description: String,
  pub text: String,
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn an_album_with_artists_cannot_clear_its_credit() {
    assert_eq!(
      AlbumTags::edited("Album", &[], true, None, None),
      Err(TagError::ArtistEmpty)
    );
    assert!(AlbumTags::edited("Album", &[], false, None, None).is_ok());
  }

  #[test]
  fn merging_uses_the_editors_year_and_type_even_when_blank() {
    let album = AlbumTags::edited("Album", &[], false, None, None).unwrap();
    let unchanged = album.for_tracks(None, None, false);
    assert_eq!((unchanged.year, unchanged.release_type), (None, None));

    let merging = album.for_tracks(None, None, true);
    assert_eq!((merging.year, merging.release_type), (Some(None), Some(None)));
  }

  #[test]
  fn placeholders_count_as_empty() {
    assert!(is_placeholder("Неизв. исполнитель"));
    assert!(is_placeholder(" unknown album "));
    assert!(!is_placeholder("Кино"));
  }

  fn by(names: &[&str]) -> Artists {
    Artists::new(names).unwrap()
  }

  #[test]
  fn tags_need_a_title() {
    assert_eq!(SongTags::new(" ", by(&["x"]), None, None), Err(TagError::TitleEmpty));
    assert_eq!(SongTags::new("x", by(&["y"]), Some("  "), None).unwrap().album(), None);
    assert_eq!(
      SongTags::new("x", by(&["y"]), None, Some(99)),
      Err(TagError::YearInvalid)
    );
    assert_eq!(
      SongTags::new("x", by(&["y"]), None, Some(1993)).unwrap().year(),
      Some(1993)
    );
  }

  #[test]
  fn numbers_stay_in_range() {
    let tags = || SongTags::new("x", by(&["y"]), None, None).unwrap();
    assert!(tags().numbered(Some(1), Some(999)).is_ok());
    assert_eq!(
      tags().numbered(Some(0), None),
      Err(TagError::NumberInvalid { max: 999 })
    );
    assert!(tags().numbered(None, Some(1000)).is_err());
  }

  #[test]
  fn album_key_falls_back_like_the_library() {
    let tags = SongTags::new("x", by(&["Artist", "Guest"]), None, None).unwrap();
    assert_eq!(tags.album_key(), None);
    let tags = SongTags::new("x", by(&["Artist", "Guest"]), Some("Hits"), None).unwrap();
    assert_eq!(tags.album_key(), Some(("Hits", &["Artist".to_owned()][..])));
    let nobody = SongTags::edited("x", None, Some("Tape"), None).unwrap();
    assert_eq!(nobody.album_key(), Some(("Tape", &[][..])));
    let tags = SongTags::new("x", by(&["Artist"]), Some("Hits"), None)
      .unwrap()
      .with_album_artists(Some(by(&["Jay", "Ye"])));
    assert_eq!(
      tags.album_key(),
      Some(("Hits", &["Jay".to_owned(), "Ye".to_owned()][..]))
    );
    let same = SongTags::new("x", by(&["Artist", "Guest"]), None, None)
      .unwrap()
      .with_album_artists(Some(by(&["Artist"])));
    assert_eq!(same.album_artists(), None);
  }

  #[test]
  fn release_types_read_the_musicbrainz_words() {
    assert_eq!(ReleaseType::parse(" EP "), Some(ReleaseType::Ep));
    assert_eq!(ReleaseType::parse("single"), Some(ReleaseType::Single));
    assert_eq!(ReleaseType::parse("compilation"), None);
  }

  #[test]
  fn file_names_are_safe() {
    let tags = SongTags::new(" Thunder? ", by(&["AC/DC", "Guest"]), None, None).unwrap();
    assert_eq!(tags.file_stem(), "AC_DC, Guest - Thunder_");
    let nobody = SongTags::new("Intro", None, None, None).unwrap();
    assert_eq!(nobody.artists(), None);
    assert_eq!(nobody.file_stem(), "Intro");
  }

  #[test]
  fn songs_take_the_art_of_the_album_they_join() {
    assert_eq!(album_move(1, Some(1)), AlbumMove::Stays);
    assert_eq!(album_move(1, Some(2)), AlbumMove::Joins(2));
    assert_eq!(album_move(1, None), AlbumMove::Starts);
  }
}
