use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use lofty::config::WriteOptions;
use lofty::file::{AudioFile as _, TaggedFile, TaggedFileExt as _};
use lofty::id3::v2::{Frame, Id3v2Tag, UnsynchronizedTextFrame};
use lofty::picture::{Picture, PictureType};
use lofty::tag::items::{Timestamp, UNKNOWN_LANGUAGE};
use lofty::tag::{Accessor as _, ItemKey, ItemValue, Tag, TagExt, TagItem, TagType};
use tempfile::NamedTempFile;
use walkdir::WalkDir;

use super::covers::CoverStore;
use super::{audio_file_info, tools::ToolKit};
use crate::application::error::{AppError, AppResult, Missing};
use crate::application::ports::{AlbumShare, AudioFile, AudioFiles, AudioListing, CoverChange, ScannedTrack, SongFiles};
use crate::application::views::{ImportCandidate, TrackFileInfo, TrackTags};
use crate::domain::ids::TrackId;
use crate::domain::artists::{ArtistRename, Artists, distinct};
use crate::domain::chapters::{Chapters, TrackChapter};
use crate::domain::library::FolderPath;
use crate::domain::tags::{AlbumTrackTags, LyricVersion, ReleaseType, SongTags, is_placeholder};

pub(crate) const AUDIO_EXTENSIONS: &[&str] = &[
  "mp3", "flac", "ogg", "oga", "opus", "m4a", "m4b", "mp4", "aac", "wav", "aif", "aiff", "wv", "ape",
];

/// Audio files on the local disk, read with lofty; embedded covers are extracted into the cover store.
pub struct LocalAudioFiles {
  covers: CoverStore,
  tools: Arc<ToolKit>,
}

impl LocalAudioFiles {
  pub fn new(covers_dir: PathBuf, tools: Arc<ToolKit>) -> Self {
    Self {
      covers: CoverStore::new(covers_dir),
      tools,
    }
  }

  /// Writes the front cover (or else any picture) under its content hash, so albums sharing art share the file.
  fn save_cover(&self, tag: &Tag) -> Option<String> {
    let (_, picture) = displayed_picture(tag)?;
    let ext = picture.mime_type().and_then(|mime| mime.ext()).unwrap_or("jpg");
    let path = self.covers.store(picture.data(), ext).ok()?;
    Some(path.to_string_lossy().into_owned())
  }

  fn rewrite_files(
    &self,
    paths: &[String],
    mut edit: impl FnMut(usize, &Path) -> AppResult<()>,
    index: &mut dyn FnMut(&[AudioFile]) -> AppResult<()>,
  ) -> AppResult<()> {
    let mut backups = Vec::with_capacity(paths.len());
    let result = (|| {
      let mut files = Vec::with_capacity(paths.len());
      for (position, path) in paths.iter().enumerate() {
        let file = Path::new(path);
        let mut original = fs::File::options()
          .read(true)
          .write(true)
          .open(file)
          .map_err(|e| unchangeable(file, e))?;
        let modified = original
          .metadata()
          .and_then(|meta| meta.modified())
          .map_err(|e| unchangeable(file, e))?;
        let mut backup = NamedTempFile::new().map_err(|e| unchangeable(file, e))?;
        io::copy(&mut original, &mut backup).map_err(|e| unchangeable(file, e))?;
        drop(original);
        backups.push((file, backup, modified));
        edit(position, file)?;
        files.push(
          self.file(file)
            .ok_or_else(|| AppError::NotFound(Missing::TrackFile(path.clone())))?,
        );
      }
      index(&files)
    })();

    if result.is_err() {
      for (path, backup, modified) in backups.into_iter().rev() {
        let restored = (|| {
          let mut copy = backup.reopen()?;
          let mut original = fs::File::options().write(true).truncate(true).open(path)?;
          io::copy(&mut copy, &mut original)?;
          original.set_modified(modified)
        })();
        if let Err(error) = restored {
          let backup_path = backup.path().display().to_string();
          let _ = backup.keep();
          eprintln!("could not restore {} from {backup_path}: {error}", path.display());
        }
      }
    }
    result
  }
}

fn import_name(source: &Path) -> AppResult<&str> {
  source.file_name().and_then(|name| name.to_str()).filter(|_| is_audio(source))
    .ok_or_else(|| unchangeable(source, "unsupported audio file"))
}

impl AudioFiles for LocalAudioFiles {
  fn import_candidate(&self, source: &Path) -> AppResult<ImportCandidate> {
    let file_name = import_name(source)?.to_owned();
    let tagged = lofty::read_from_path(source).map_err(|e| unchangeable(source, e))?;
    let text = SongText::of(tagged.primary_tag().or_else(|| tagged.first_tag()), source);
    Ok(ImportCandidate {
      file_name,
      title: text.title,
      artists: names(text.artists.as_ref()),
      duration_ms: duration_ms(&tagged),
    })
  }

  fn copy_song(
    &self,
    source: &Path,
    folder: &FolderPath,
    allow_copy: bool,
    index: &mut dyn FnMut(&Path) -> AppResult<TrackId>,
  ) -> AppResult<Option<TrackId>> {
    let name = import_name(source)?;
    let (stem, ext) = name.rsplit_once('.').ok_or_else(|| unchangeable(source, "missing extension"))?;
    let root = folder.as_path();
    let mut target = root.join(name);
    if !allow_copy && target.exists() {
      return Ok(None);
    }
    let mut input = fs::File::open(source).map_err(|e| unchangeable(source, e))?;
    let mut temp = NamedTempFile::new_in(root).map_err(|e| unchangeable(root, e))?;
    io::copy(&mut input, &mut temp).map_err(|e| unchangeable(source, e))?;
    for number in 1u32.. {
      match temp.persist_noclobber(&target) {
        Ok(file) => {
          drop(file);
          return index(&target).map(Some).inspect_err(|_| {
            let _ = fs::remove_file(&target);
          });
        }
        Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => {
          if !allow_copy {
            return Ok(None);
          }
          temp = e.file;
          target = root.join(format!("{stem} ({number}).{ext}"));
        }
        Err(e) => return Err(unchangeable(&target, e.error)),
      }
    }
    Err(unchangeable(source, "no available file name"))
  }

  fn creation_time(&self, path: &Path) -> Option<i64> {
    let metadata = fs::metadata(path).ok()?;
    let since_epoch = metadata.created().ok()?.duration_since(UNIX_EPOCH).ok()?;
    i64::try_from(since_epoch.as_secs()).ok()
  }

  fn list(&self, folder: &FolderPath) -> AudioListing {
    let mut complete = true;
    let files = WalkDir::new(folder.as_path())
      .follow_links(true)
      .into_iter()
      .filter_map(|entry| entry.inspect_err(|_| complete = false).ok())
      .filter(|entry| entry.file_type().is_file() && is_audio(entry.path()))
      .map(|entry| AudioFile {
        path: entry.path().to_string_lossy().into_owned(),
        modified: modified(entry.metadata().ok()),
      })
      .collect();
    AudioListing { files, complete }
  }

  fn file(&self, path: &Path) -> Option<AudioFile> {
    let meta = fs::metadata(path).ok().filter(|meta| meta.is_file())?;
    Some(AudioFile {
      path: path.to_string_lossy().into_owned(),
      modified: modified(Some(meta)),
    })
  }

  fn read(&self, file: &AudioFile) -> Option<ScannedTrack> {
    let path = Path::new(&file.path);
    let tagged = lofty::read_from_path(path)
      .inspect_err(|error| eprintln!("skipping {}: {error}", file.path))
      .ok()?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
    let text = SongText::of(tag, path);
    let album_artists = album_owners(text.album_artists, text.artists.as_ref());
    Some(ScannedTrack {
      path: file.path.clone(),
      title: text.title,
      album_artists,
      artists: text.artists,
      album: text.album,
      year: tag.and_then(|t| t.date()).map(|date| u32::from(date.year)),
      release_type: text.release_type,
      track_no: place(tag.and_then(|t| t.track())),
      disc_no: place(tag.and_then(|t| t.disk())),
      genres: text.genres,
      duration_ms: duration_ms(&tagged),
      modified: file.modified,
      cover: tag.and_then(|t| self.save_cover(t)),
    })
  }
}

/// A track or disc number as a file holds it; some taggers write 0 for a song without one, which counts as none.
fn place(number: Option<u32>) -> Option<u32> {
  number.filter(|&number| number > 0)
}

impl SongFiles for LocalAudioFiles {
  fn tags(&self, path: &Path) -> AppResult<TrackTags> {
    let tagged = lofty::read_from_path(path).map_err(|e| unchangeable(path, e))?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
    let text = SongText::of(tag, path);
    Ok(TrackTags {
      path: path.to_string_lossy().into_owned(),
      title: text.title,
      artists: names(text.artists.as_ref()),
      album_artists: names(text.album_artists.as_ref()),
      album: text.album,
      year: tag.and_then(|t| t.date()).map(|date| date.year),
      release_type: text.release_type,
      track_no: place(tag.and_then(|t| t.track())),
      disc_no: place(tag.and_then(|t| t.disk())),
      genres: text.genres,
      composers: text.composers,
      lyricists: text.lyricists,
      comment: text.comment,
      lyrics: tag.map(embedded_lyrics).unwrap_or_default(),
      id3_lyrics: tagged.primary_tag_type() == TagType::Id3v2,
      format: audio_extension(path).unwrap_or_default(),
      bitrate_kbps: tagged.properties().audio_bitrate(),
      duration_ms: duration_ms(&tagged),
    })
  }

  fn file_info(&self, path: &Path) -> AppResult<TrackFileInfo> {
    let file = fs::File::open(path).map_err(|error| unchangeable(path, error))?;
    let size_bytes = file.metadata().map_err(|error| unchangeable(path, error))?.len();
    let tagged = lofty::probe::Probe::new(io::BufReader::new(file))
      .guess_file_type()
      .map_err(|error| unchangeable(path, error))?
      .read()
      .map_err(|error| unchangeable(path, error))?;
    Ok(audio_file_info::describe(path, size_bytes, &tagged, &self.tools))
  }

  fn write_song(&self, path: &Path, tags: &SongTags, cover: &CoverChange) -> AppResult<()> {
    rewrite(path, |tag| {
      set_song_tags(tag, tags)?;
      set_cover(tag, cover)
    })
  }

  fn chapters(&self, path: &Path) -> AppResult<Option<Vec<TrackChapter>>> {
    super::chapters::read(path)
  }

  fn write_chapters(&self, path: &Path, chapters: &Chapters) -> AppResult<()> {
    super::chapters::write(path, chapters)
  }

  fn write_album_art(&self, path: &Path, share: &AlbumShare) -> AppResult<()> {
    rewrite(path, |tag| {
      set_year(tag, share.year);
      set_release_type(tag, share.release_type);
      if let Some(owners) = share.owners {
        set_credit(tag, Credit::ALBUM, Artists::new(owners).ok().as_ref());
      }
      set_cover(tag, share.cover)
    })
  }

  fn write_song_and_album_art(
    &self,
    paths: &[String],
    tags: &SongTags,
    share: &AlbumShare,
    index: &mut dyn FnMut(&[AudioFile]) -> AppResult<()>,
  ) -> AppResult<()> {
    self.rewrite_files(
      paths,
      |position, file| {
        if position == 0 {
          self.write_song(file, tags, share.cover)
        } else {
          self.write_album_art(file, share)
        }
      },
      index,
    )
  }

  fn write_album_details(
    &self,
    paths: &[String],
    tags: &AlbumTrackTags<'_>,
    cover: &CoverChange,
    index: &mut dyn FnMut(&[AudioFile]) -> AppResult<()>,
  ) -> AppResult<()> {
    let picture = match cover {
      CoverChange::Set { path } => Some(read_cover(path)?),
      _ => None,
    };
    self.rewrite_files(
      paths,
      |_, file| {
        rewrite(file, |tag| {
          tag.set_album(tags.album.title().to_owned());
          if album_owners(credited(tag, Credit::ALBUM), credited(tag, Credit::TRACK).as_ref()).as_ref()
            != tags.album.artists()
          {
            set_credit(tag, Credit::ALBUM, tags.album.artists());
          }
          if let Some(year) = tags.year && tag.date().map(|date| date.year) != year {
            set_year(tag, year);
          }
          if let Some(release_type) = tags.release_type && release_type_of(tag) != release_type {
            set_release_type(tag, release_type);
          }
          if let Some(picture) = &picture {
            set_front_picture(tag, picture.clone());
            Ok(())
          } else {
            set_cover(tag, cover)
          }
        })?;
        let saved = lofty::read_from_path(file).map_err(|e| unchangeable(file, e))?;
        let tag = saved.primary_tag().or_else(|| saved.first_tag());
        let text = SongText::of(tag, file);
        let owners = album_owners(text.album_artists, text.artists.as_ref());
        let saved_cover = tag.and_then(displayed_picture).map(|(_, picture)| picture.data());
        let cover_saved = match cover {
          CoverChange::Keep => true,
          CoverChange::Set { .. } => saved_cover == picture.as_ref().map(Picture::data),
          CoverChange::Remove => saved_cover.is_none(),
        };
        if text.album.as_deref() != Some(tags.album.title())
          || owners.as_ref() != tags.album.artists()
          || tags.year.is_some_and(|year| tag.and_then(|tag| tag.date()).map(|date| date.year) != year)
          || tags.release_type.is_some_and(|release_type| text.release_type != release_type)
          || !cover_saved
        {
          return Err(unchangeable(file, "the format cannot hold tags"));
        }
        Ok(())
      },
      index,
    )
  }

  fn write_artist_credits(
    &self,
    paths: &[String],
    rename: &ArtistRename<'_>,
    index: &mut dyn FnMut(&[AudioFile]) -> AppResult<()>,
  ) -> AppResult<()> {
    self.rewrite_files(
      paths,
      |_, file| {
        let before = lofty::read_from_path(file).map_err(|error| unchangeable(file, error))?;
        let tag = before.primary_tag().or_else(|| before.first_tag());
        let track = tag.and_then(|tag| credited(tag, Credit::TRACK));
        let album = tag.and_then(|tag| credited(tag, Credit::ALBUM));
        let next_track = rename.credit(track.as_ref());
        let next_album = rename.credit(album.as_ref());
        if track == next_track && album == next_album {
          return Ok(());
        }

        rewrite(file, |tag| {
          if track != next_track {
            set_credit(tag, Credit::TRACK, next_track.as_ref());
          }
          if album != next_album {
            set_credit(tag, Credit::ALBUM, next_album.as_ref());
          }
          Ok(())
        })?;
        let saved = lofty::read_from_path(file).map_err(|error| unchangeable(file, error))?;
        let tag = saved.primary_tag().or_else(|| saved.first_tag());
        if tag.and_then(|tag| credited(tag, Credit::TRACK)) != next_track
          || tag.and_then(|tag| credited(tag, Credit::ALBUM)) != next_album
        {
          return Err(unchangeable(file, "the format cannot hold tags"));
        }
        Ok(())
      },
      index,
    )
  }

  fn rename_genre(&self, path: &Path, name: &str, new_name: &str) -> AppResult<Vec<String>> {
    let mut file = lofty::read_from_path(path).map_err(|e| unchangeable(path, e))?;
    let Some(tag) = file.primary_tag().or_else(|| file.first_tag()) else {
      return Ok(Vec::new());
    };
    let genres = names_of(tag, ItemKey::Genre);
    if !genres.iter().any(|genre| genre == name) {
      return Ok(genres);
    }

    let new_key = new_name.to_lowercase();
    let renamed = distinct(genres.iter().map(|genre| {
      if genre == name || genre.to_lowercase() == new_key {
        new_name
      } else {
        genre.as_str()
      }
    }));
    let kind = tag.tag_type();
    save_genres(path, &mut file, Some(kind), &renamed)?;
    Ok(renamed)
  }

  fn add_genre(&self, path: &Path, name: &str) -> AppResult<Vec<String>> {
    let mut file = lofty::read_from_path(path).map_err(|e| unchangeable(path, e))?;
    let tag = file.primary_tag().or_else(|| file.first_tag());
    let kind = tag.map(Tag::tag_type);
    let mut genres = tag.map(|tag| names_of(tag, ItemKey::Genre)).unwrap_or_default();
    let key = name.to_lowercase();
    if let Some(existing) = genres.iter_mut().find(|genre| genre.to_lowercase() == key) {
      if existing.as_str() == name {
        return Ok(genres);
      }
      *existing = name.to_owned();
    } else {
      genres.push(name.to_owned());
    }
    save_genres(path, &mut file, kind, &genres)?;
    Ok(genres)
  }

  fn lyrics(&self, path: &Path) -> AppResult<(bool, Vec<LyricVersion>)> {
    let file = lofty::read_from_path(path).map_err(|e| unchangeable(path, e))?;
    let tag = file.primary_tag().or_else(|| file.first_tag());
    Ok((file.primary_tag_type() == TagType::Id3v2, tag.map(embedded_lyrics).unwrap_or_default()))
  }

  fn write_lyrics(&self, path: &Path, expected: &[LyricVersion], versions: &[LyricVersion]) -> AppResult<()> {
    rewrite(path, |tag| {
      if embedded_lyrics(tag) != expected {
        return Err(unchangeable(path, "Lyrics have changed since they were opened"));
      }
      set_lyrics(tag, versions)
    })
  }
}

/// The text tags of a file, trimmed, with blank ones as missing; a file without a title is named after itself.
struct SongText {
  title: String,
  artists: Option<Artists>,
  album_artists: Option<Artists>,
  album: Option<String>,
  release_type: Option<ReleaseType>,
  genres: Vec<String>,
  composers: Vec<String>,
  lyricists: Vec<String>,
  comment: Option<String>,
}

impl SongText {
  fn of(tag: Option<&Tag>, path: &Path) -> Self {
    let text = |read: fn(&Tag) -> Option<String>| {
      tag
        .and_then(read)
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty() && !is_placeholder(s))
    };
    Self {
      title: text(|t| t.title().map(|s| s.into_owned())).unwrap_or_else(|| {
        path
          .file_stem()
          .map_or_else(String::new, |stem| stem.to_string_lossy().into_owned())
      }),
      artists: tag.and_then(|t| credited(t, Credit::TRACK)),
      album_artists: tag.and_then(|t| credited(t, Credit::ALBUM)),
      album: text(|t| t.album().map(|s| s.into_owned())),
      release_type: tag.and_then(release_type_of),
      genres: tag.map(|t| names_of(t, ItemKey::Genre)).unwrap_or_default(),
      composers: tag.map(|t| names_of(t, ItemKey::Composer)).unwrap_or_default(),
      lyricists: tag.map(|t| names_of(t, ItemKey::Lyricist)).unwrap_or_default(),
      comment: text(|t| t.comment().map(|s| s.into_owned())),
    }
  }
}

/// The tags one credit of artists is kept in: all names in one line for players that read only that, and the names
/// one by one for those that know the list.
#[derive(Clone, Copy)]
struct Credit {
  line: ItemKey,
  list: ItemKey,
}

impl Credit {
  const TRACK: Self = Self {
    line: ItemKey::TrackArtist,
    list: ItemKey::TrackArtists,
  };
  const ALBUM: Self = Self {
    line: ItemKey::AlbumArtist,
    list: ItemKey::AlbumArtists,
  };
}

/// Every value the tag holds under `key`, split further on `separators`; ID3v2.4 keeps several values of one frame in
/// a single string, split by NUL.
fn listed<'a>(tag: &'a Tag, key: ItemKey, separators: &'a [char]) -> impl Iterator<Item = &'a str> {
  tag
    .get_strings(key)
    .flat_map(|value| value.split('\0'))
    .flat_map(move |value| value.split(separators))
}

/// The distinct values of a tag that lists names or words, such as genres or composers, with placeholders left out;
/// a ";" separates values in files whose format keeps only one.
fn names_of(tag: &Tag, key: ItemKey) -> Vec<String> {
  distinct(listed(tag, key, &[';']).filter(|value| !is_placeholder(value)))
}

/// The names a tagger listed one by one, or else the names in the line credit, each split on the separators that never
/// occur inside a name.
fn credited(tag: &Tag, credit: Credit) -> Option<Artists> {
  let named = listed(tag, credit.list, &[]).filter(|name| !is_placeholder(name));
  Artists::new(named).ok().or_else(|| {
    let names = listed(tag, credit.line, &[])
      .filter_map(|line| Artists::parse(line).ok())
      .flat_map(|artists| artists.names().to_vec())
      .filter(|name| !is_placeholder(name));
    Artists::new(names).ok()
  })
}

fn album_owners(credit: Option<Artists>, artists: Option<&Artists>) -> Option<Artists> {
  credit.or_else(|| artists.and_then(|artists| Artists::new([artists.main()]).ok()))
}

fn release_type_of(tag: &Tag) -> Option<ReleaseType> {
  // Taggers put the primary type first and secondary types such as `compilation` after it.
  listed(tag, ItemKey::MusicBrainzReleaseType, &['/', ';']).find_map(ReleaseType::parse)
}

/// The names of a credit as the edit dialog lists them; empty for nobody.
fn names(artists: Option<&Artists>) -> Vec<String> {
  artists.map(|artists| artists.names().to_vec()).unwrap_or_default()
}

pub(super) fn duration_ms(tagged: &TaggedFile) -> u32 {
  u32::try_from(tagged.properties().duration().as_millis()).unwrap_or(u32::MAX)
}

pub(super) fn audio_extension(path: &Path) -> Option<String> {
  path.extension().map(|extension| extension.to_string_lossy().to_uppercase())
}

pub(super) fn unchangeable(path: &Path, error: impl std::fmt::Display) -> AppError {
  AppError::SongFile(format!("{}: {error}", path.display()))
}

/// The file's main tag, added first when the file has none.
pub fn main_tag(file: &mut TaggedFile) -> Option<&mut Tag> {
  if file.primary_tag().is_none() {
    let kind = file.primary_tag_type();
    file.insert_tag(Tag::new(kind));
  }
  file.primary_tag_mut()
}

/// Reads the file, lets `change` edit its main tag and saves it in place.
fn rewrite(path: &Path, change: impl FnOnce(&mut Tag) -> AppResult<()>) -> AppResult<()> {
  let mut file = lofty::read_from_path(path).map_err(|e| unchangeable(path, e))?;
  let tag = main_tag(&mut file).ok_or_else(|| unchangeable(path, "the format cannot hold tags"))?;
  change(tag)?;
  mend_languages(tag);
  save_tags(path, &file)
}

fn save_tags(path: &Path, file: &TaggedFile) -> AppResult<()> {
  // Lofty converts generic USLT items through an unordered map. Preserve the file order even on unrelated edits.
  if let Some(tag) = file.tag(TagType::Id3v2)
    && tag.get_items(ItemKey::UnsyncLyrics).count() > 1
  {
    for current in file.tags() {
      if !file.tag_support(current.tag_type()).is_writable() { continue; }
      let options = WriteOptions::default();
      if current.tag_type() != TagType::Id3v2 {
        current.save_to_path(path, options).map_err(|e| unchangeable(path, explained(&e)))?;
        continue;
      }
      let mut rest = tag.clone();
      rest.remove_key(ItemKey::UnsyncLyrics);
      let mut id3 = Id3v2Tag::from(rest);
      for item in tag.get_items(ItemKey::UnsyncLyrics) {
        let frame = UnsynchronizedTextFrame::new(
          lofty::TextEncoding::UTF8,
          *item.lang(),
          item.description().to_owned(),
          item.value().text().unwrap_or_default().to_owned(),
        );
        if id3.insert(Frame::UnsynchronizedText(frame)).is_some() {
          return Err(unchangeable(path, "Use a different description for lyrics in the same language"));
        }
      }
      id3.save_to_path(path, options).map_err(|e| unchangeable(path, explained(&e)))?;
    }
    return Ok(());
  }
  file
    .save_to_path(path, WriteOptions::default())
    .map_err(|e| unchangeable(path, explained(&e)))
}

fn save_genres(path: &Path, file: &mut TaggedFile, kind: Option<TagType>, genres: &[String]) -> AppResult<()> {
  let tag = match kind {
    // ID3v1 stores a genre code. Carry its tags into the primary format for a free-text name.
    Some(TagType::Id3v1) => {
      let mut primary = file
        .tag(TagType::Id3v1)
        .cloned()
        .ok_or_else(|| unchangeable(path, "the genre tag could not be opened"))?;
      let primary_kind = file.primary_tag_type();
      primary.re_map(primary_kind);
      file.insert_tag(primary);
      file.tag_mut(primary_kind)
    }
    Some(kind) => file.tag_mut(kind),
    None => main_tag(file),
  }
  .ok_or_else(|| unchangeable(path, "the genre tag could not be opened"))?;
  set_values(tag, ItemKey::Genre, genres);
  mend_languages(tag);
  save_tags(path, file)
}

/// The keys lyrics are found under: lofty files ID3's USLT frame under its own key, other formats under the general one.
const LYRICS_KEYS: [ItemKey; 2] = [ItemKey::Lyrics, ItemKey::UnsyncLyrics];

fn embedded_lyrics(tag: &Tag) -> Vec<LyricVersion> {
  LYRICS_KEYS.into_iter().flat_map(|key| tag.get_items(key)).filter_map(|item| {
    let text = item.value().text()?.to_owned();
    if text.trim().is_empty() { return None; }
    Some(LyricVersion {
      language: String::from_utf8_lossy(item.lang()).to_ascii_lowercase(),
      description: item.description().to_owned(),
      text,
    })
  }).collect()
}

fn set_lyrics(tag: &mut Tag, versions: &[LyricVersion]) -> AppResult<()> {
  let existing = embedded_lyrics(tag);
  if existing == versions { return Ok(()); }
  if tag.tag_type() != TagType::Id3v2 {
    if existing.first() == versions.first() { return Ok(()); }
    let key = LYRICS_KEYS.into_iter().find(|key| tag.get_strings(*key).any(|s| !s.trim().is_empty()))
      .unwrap_or_else(|| lyrics_key(tag.tag_type()));
    let mut items: Vec<_> = tag.take(key).collect();
    if let Some(i) = items.iter().position(|v| v.value().text().is_some_and(|s| !s.trim().is_empty())) {
      items.remove(i);
    }
    if let Some(version) = versions.first() {
      tag.push_unchecked(TagItem::new(key, ItemValue::Text(version.text.clone())));
    }
    for item in items { tag.push_unchecked(item); }
    return Ok(());
  }
  let mut seen = std::collections::HashSet::new();
  let mut frames = Vec::new();
  for v in versions {
    let lang = v.language.as_bytes().try_into().ok().filter(|code: &[u8; 3]| code.iter().all(u8::is_ascii_alphabetic))
      .unwrap_or(UNKNOWN_LANGUAGE);
    if !seen.insert((lang, &v.description)) {
      return Err(AppError::SongFile("Use a different description for lyrics in the same language".into()));
    }
    let mut frame = TagItem::new(ItemKey::UnsyncLyrics, ItemValue::Text(v.text.clone()));
    frame.set_lang(lang);
    frame.set_description(v.description.clone());
    frames.push(frame);
  }
  tag.remove_key(ItemKey::UnsyncLyrics);
  for frame in frames { tag.push_unchecked(frame); }
  Ok(())
}

/// The key a tag of `kind` keeps lyrics under; ID3 has no frame for the general key and would drop them.
fn lyrics_key(kind: TagType) -> ItemKey {
  match kind {
    TagType::Id3v2 => ItemKey::UnsyncLyrics,
    _ => ItemKey::Lyrics,
  }
}

/// Gives a language to lyrics and comments whose language code is broken, such as the blanks some taggers leave: ID3
/// reads such frames but refuses to write them, which would leave the whole file unchangeable.
fn mend_languages(tag: &mut Tag) {
  let valid = |item: &TagItem| item.lang().iter().all(u8::is_ascii_alphabetic);
  for key in [ItemKey::Lyrics, ItemKey::UnsyncLyrics, ItemKey::Comment] {
    if tag.get_items(key).all(valid) {
      continue;
    }
    let items: Vec<TagItem> = tag.take(key).collect();
    for mut item in items {
      if !valid(&item) {
        item.set_lang(UNKNOWN_LANGUAGE);
      }
      // they came from this tag, and the checked push turns down lyrics, which ID3 keeps in a frame of their own
      tag.push_unchecked(item);
    }
  }
}

/// An error with the causes under it, as lofty names only the outermost step, such as `failed to write Mpeg file`.
fn explained(error: &dyn std::error::Error) -> String {
  let mut text = error.to_string();
  let mut cause = error.source();
  while let Some(inner) = cause {
    text.push_str(": ");
    text.push_str(&inner.to_string());
    cause = inner.source();
  }
  text
}

/// Catalog MP3s already carry their own metadata. Only replace fields supplied by the download.
pub(super) fn set_catalog_tags<'a>(file: &'a mut TaggedFile, tags: &SongTags) -> Option<&'a mut Tag> {
  if file.primary_tag().is_none()
    && let Some(mut existing) = file.first_tag().cloned()
  {
    existing.re_map(file.primary_tag_type());
    file.insert_tag(existing);
  }
  let tag = main_tag(file)?;
  if let Some(title) = tags.title() {
    tag.set_title(title.to_owned());
  }
  if let Some(artists) = tags.artists() {
    set_credit(tag, Credit::TRACK, Some(artists));
  }
  if let Some(album) = tags.album().filter(|name| !is_placeholder(name)) {
    tag.set_album(album.to_owned());
  }
  if tags.year().is_some() {
    set_year(tag, tags.year());
  }
  mend_languages(tag);
  Some(tag)
}

/// Writes every song tag, removing the ones `tags` leaves empty.
pub fn set_song_tags(tag: &mut Tag, tags: &SongTags) -> AppResult<()> {
  match tags.title() {
    Some(title) => tag.set_title(title.to_owned()),
    None => tag.remove_title(),
  }
  set_credit(tag, Credit::TRACK, tags.artists());
  // the file names whose album it is even when that is the main artist, as other players group albums by it
  set_credit(tag, Credit::ALBUM, Artists::new(tags.album_owners()).ok().as_ref());
  match tags.album() {
    Some(album) => tag.set_album(album.to_owned()),
    None => tag.remove_album(),
  }
  set_year(tag, tags.year());
  set_release_type(tag, tags.release_type());
  match tags.track_no() {
    Some(n) => tag.set_track(n),
    None => tag.remove_track(),
  }
  match tags.disc_no() {
    Some(n) => tag.set_disk(n),
    None => tag.remove_disk(),
  }
  set_values(tag, ItemKey::Genre, tags.genres());
  set_values(tag, ItemKey::Composer, tags.composers());
  set_values(tag, ItemKey::Lyricist, tags.lyricists());
  match tags.comment() {
    Some(comment) => tag.set_comment(comment.to_owned()),
    None => tag.remove_comment(),
  }
  set_lyrics(tag, tags.lyrics())
}

/// Replaces the values under `key` with these, which lofty writes as one field holding several values.
fn set_values<S: AsRef<str>>(tag: &mut Tag, key: ItemKey, values: impl IntoIterator<Item = S>) {
  tag.remove_key(key);
  for value in values {
    tag.push(TagItem::new(key, ItemValue::Text(value.as_ref().to_owned())));
  }
}

/// Writes a plain credit and also a list when the plain credit cannot round-trip the names.
fn set_credit(tag: &mut Tag, credit: Credit, artists: Option<&Artists>) {
  tag.remove_key(credit.list);
  match artists {
    Some(artists) => {
      let line = artists.credit();
      let needs_list = artists.names().len() > 1 || Artists::parse(&line).as_ref() != Ok(artists);
      tag.insert_text(credit.line, line);
      if needs_list {
        set_values(tag, credit.list, artists.names());
      }
    }
    None => tag.remove_key(credit.line),
  }
}

/// Puts the primary release type first and keeps the secondary ones a tagger wrote after it, such as `compilation`.
fn set_release_type(tag: &mut Tag, release_type: Option<ReleaseType>) {
  let key = ItemKey::MusicBrainzReleaseType;
  let secondary: Vec<String> = listed(tag, key, &['/', ';'])
    .map(str::trim)
    .filter(|value| !value.is_empty() && ReleaseType::parse(value).is_none())
    .map(str::to_owned)
    .collect();
  let primary = release_type.map(|kind| kind.tag().to_owned());
  set_values(tag, key, primary.into_iter().chain(secondary));
}

fn set_year(tag: &mut Tag, year: Option<u16>) {
  match year {
    Some(year) => tag.set_date(Timestamp {
      year,
      ..Timestamp::default()
    }),
    None => tag.remove_date(),
  }
}

pub(super) fn displayed_picture(tag: &Tag) -> Option<(usize, &Picture)> {
  let pictures = tag.pictures();
  pictures
    .iter()
    .enumerate()
    .find(|(_, picture)| picture.pic_type() == PictureType::CoverFront)
    .or_else(|| pictures.first().map(|picture| (0, picture)))
}

fn read_cover(path: &str) -> AppResult<Picture> {
  let image = Path::new(path);
  let mut reader = fs::File::open(image).map_err(|e| AppError::Image(format!("{}: {e}", image.display())))?;
  let mut picture = Picture::from_reader(&mut reader).map_err(|e| AppError::Image(e.to_string()))?;
  picture.set_pic_type(PictureType::CoverFront);
  Ok(picture)
}

/// Replaces the front cover with the image file `cover` names, or drops every picture so no other one stands in.
fn set_cover(tag: &mut Tag, cover: &CoverChange) -> AppResult<()> {
  match cover {
    CoverChange::Keep => {}
    CoverChange::Remove => {
      while !tag.pictures().is_empty() {
        tag.remove_picture(0);
      }
    }
    CoverChange::Set { path } => {
      let picture = read_cover(path)?;
      set_front_picture(tag, picture);
    }
  }
  Ok(())
}

fn set_front_picture(tag: &mut Tag, picture: Picture) {
  // Formats such as M4A display the first picture and do not keep its front-cover type.
  let position = displayed_picture(tag).map_or(0, |(position, _)| position);
  tag.set_picture(position, picture);
}

/// Modification time in Unix seconds, the stamp that tells a scan whether a file changed.
fn modified(meta: Option<fs::Metadata>) -> i64 {
  meta
    .and_then(|meta| meta.modified().ok())
    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
    .map_or(0, |duration| i64::try_from(duration.as_secs()).unwrap_or(i64::MAX))
}

fn is_audio(path: &Path) -> bool {
  path
    .extension()
    .and_then(|ext| ext.to_str())
    .is_some_and(|ext| AUDIO_EXTENSIONS.iter().any(|known| known.eq_ignore_ascii_case(ext)))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn blank_lyrics_languages_are_mended() {
    let mut tag = Tag::new(TagType::Id3v2);
    let mut lyrics = TagItem::new(ItemKey::UnsyncLyrics, ItemValue::Text("la la".to_owned()));
    lyrics.set_lang(*b"   ");
    tag.push_unchecked(lyrics);
    tag.push(TagItem::new(ItemKey::Comment, ItemValue::Text("fine".to_owned())));
    mend_languages(&mut tag);
    assert!(
      tag.items().all(|item| item.lang().iter().all(u8::is_ascii_alphabetic)),
      "{:?}",
      tag.items().map(TagItem::lang).collect::<Vec<_>>()
    );
    assert_eq!(tag.get_string(ItemKey::UnsyncLyrics), Some("la la"));
  }

  /// A short silent MP3 without tags: MPEG-1 layer III frames at 128 kbps and 44.1 kHz, 417 bytes each.
  fn silent_mp3(path: &Path) {
    let mut frame = vec![0u8; 417];
    frame[..4].copy_from_slice(&[0xFF, 0xFB, 0x90, 0x64]);
    fs::write(path, frame.repeat(20)).unwrap();
  }

  #[test]
  fn lyric_versions_keep_order_and_leave_sylt_intact() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lyrics.mp3");
    silent_mp3(&path);
    let frame = b"SYLT\0\0\0\x0f\0\0\x03eng\x02\x01\0abc\0\0\0\0\x10";
    let audio = fs::read(&path).unwrap();
    fs::write(&path, [b"ID3\x04\0\0\0\0\0\x19".as_slice(), frame, &audio].concat()).unwrap();
    fs::write(path.with_extension("lrc"), "external").unwrap();
    let files = LocalAudioFiles::new(dir.path().join("covers"), Arc::new(ToolKit::new(dir.path().join("tools"))));
    assert!(files.lyrics(&path).unwrap().1.is_empty());
    let version = |lang: &str, description: &str| LyricVersion {
      language: lang.into(), description: description.into(), text: format!("{lang} words"),
    };
    let mut list = vec![version("jpn", ""), version("rus", ""), version("jpn", "Romanization")];
    files.write_lyrics(&path, &[], &list).unwrap();
    assert_eq!(files.lyrics(&path).unwrap().1, list);
    let before = list.clone();
    list.swap(0, 2);
    files.write_lyrics(&path, &before, &list).unwrap();
    assert_eq!(files.lyrics(&path).unwrap().1, list);
    assert!(files.write_lyrics(&path, &list, &[list[0].clone(), list[0].clone()]).is_err());
    files.write_lyrics(&path, &list, &list[..2]).unwrap();
    assert_eq!(files.lyrics(&path).unwrap().1, list[..2]);
    assert!(fs::read(path).unwrap().windows(frame.len()).any(|bytes| bytes == frame));
  }

  #[test]
  fn lists_and_album_parts_survive_a_round_trip() {
    let dir = std::env::temp_dir().join(format!("aio-tags-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("song.mp3");
    silent_mp3(&path);
    let files = LocalAudioFiles::new(dir.join("covers"), Arc::new(ToolKit::new(dir.join("tools"))));
    rewrite(&path, |tag| {
      // a secondary type a tagger wrote stays behind the primary one
      tag.push(TagItem::new(
        ItemKey::MusicBrainzReleaseType,
        ItemValue::Text("compilation".to_owned()),
      ));
      Ok(())
    })
    .unwrap();
    let tags = SongTags::new("Song", Artists::new(["Jay"]).unwrap(), Some("Throne"), Some(2011))
      .unwrap()
      .with_album_artists(Some(Artists::new(["Jay", "Ye"]).unwrap()))
      .with_release_type(Some(ReleaseType::Ep))
      .with_genres(["Rap", "Soul"])
      .with_writers(["Jay", "Ye"], ["Frank"])
      .with_comment(Some("first take"))
      .with_lyrics(vec![
        LyricVersion { language: "jpn".into(), description: "Original".into(), text: "[00:01.00]la la".into() },
        LyricVersion { language: "jpn".into(), description: "Romanization".into(), text: "La".into() },
      ]);
    files.write_song(&path, &tags, &CoverChange::Keep).unwrap();

    let read = files.tags(&path).unwrap();
    assert_eq!(read.album_artists, ["Jay", "Ye"]);
    assert_eq!(read.release_type, Some(ReleaseType::Ep));
    assert_eq!(read.genres, ["Rap", "Soul"]);
    assert_eq!(
      (read.composers, read.lyricists),
      (vec!["Jay".to_owned(), "Ye".to_owned()], vec!["Frank".to_owned()])
    );
    assert_eq!(read.comment.as_deref(), Some("first take"));
    assert_eq!(read.lyrics, tags.lyrics());
    files
      .write_song(&path, &tags.clone().with_lyrics(vec![]), &CoverChange::Keep)
      .unwrap();
    assert!(files.tags(&path).unwrap().lyrics.is_empty());
    let tagged = lofty::read_from_path(&path).unwrap();
    let kinds: Vec<&str> = listed(tagged.primary_tag().unwrap(), ItemKey::MusicBrainzReleaseType, &['/']).collect();
    assert_eq!(kinds, ["ep", "compilation"]);

    let owners = ["Ye".to_owned()];
    let share = AlbumShare {
      year: Some(2011),
      release_type: Some(ReleaseType::Single),
      owners: Some(&owners),
      cover: &CoverChange::Keep,
    };
    files.write_album_art(&path, &share).unwrap();
    let read = files.tags(&path).unwrap();
    assert_eq!(
      (read.album_artists, read.release_type),
      (vec!["Ye".to_owned()], Some(ReleaseType::Single))
    );
    assert_eq!(read.genres, ["Rap", "Soul"]);
    fs::remove_dir_all(&dir).unwrap();
  }
}
