use std::borrow::Cow;
use std::fs;
use std::path::Path;
use std::time::Duration;

use lofty::config::{ParseOptions, WriteOptions};
use lofty::file::TaggedFileExt;
use lofty::id3::v2::{
  ChapterFrame, ChapterTableOfContentsFrame, CtocFlags, Frame, FrameId, FrameList, Id3v2Tag, Id3v2Version,
  TextInformationFrame,
};
use lofty::ogg::tag::VorbisComments;
use lofty::probe::Probe;
use lofty::tag::{TagExt, TagType};

use super::files::unchangeable;
use crate::application::error::{AppError, AppResult};
use crate::domain::chapters::{Chapters, TrackChapter};

#[derive(Clone, Copy)]
enum Format {
  Mp3,
  Mp4,
  Vorbis,
}

const FORMATS: &[(&str, Format)] = &[
  ("mp3", Format::Mp3),
  ("m4a", Format::Mp4),
  ("m4b", Format::Mp4),
  ("flac", Format::Vorbis),
  ("ogg", Format::Vorbis),
  ("oga", Format::Vorbis),
  ("opus", Format::Vorbis),
];

pub(crate) fn extensions() -> Vec<&'static str> {
  FORMATS.iter().map(|(extension, _)| *extension).collect()
}

fn format(path: &Path) -> Option<Format> {
  let suffix = path.extension()?.to_str()?;
  FORMATS
    .iter()
    .find(|(extension, _)| extension.eq_ignore_ascii_case(suffix))
    .map(|(_, format)| *format)
}

pub(super) fn read(path: &Path) -> AppResult<Option<Vec<TrackChapter>>> {
  format(path).map(|format| read_as(path, format)).transpose()
}

fn read_as(path: &Path, format: Format) -> AppResult<Vec<TrackChapter>> {
  let mut chapters: Vec<TrackChapter> = match format {
    Format::Mp3 => id3(path)?
      .iter()
      .filter_map(|frame| match frame {
        Frame::Chapter(chapter) => Some(TrackChapter {
          start_ms: chapter.times.start,
          title: chapter.title().unwrap_or_default().to_owned(),
        }),
        _ => None,
      })
      .collect(),
    Format::Mp4 => {
      let config = mp4ameta::ReadConfig {
        read_chapter_list: true,
        read_chapter_track: true,
        ..mp4ameta::ReadConfig::NONE
      };
      let tag = mp4ameta::Tag::read_with_path(path, &config).map_err(|error| unchangeable(path, error))?;
      tag
        .chapters()
        .iter()
        .filter_map(|chapter| {
          Some(TrackChapter {
            start_ms: u32::try_from(chapter.start.as_millis()).ok()?,
            title: chapter.title.clone(),
          })
        })
        .collect()
    }
    Format::Vorbis => {
      let tag = vorbis(path)?;
      tag
        .items()
        .filter_map(|(key, value)| {
          let (_, is_name) = vorbis_key(key)?;
          if is_name {
            return None;
          }
          Some(TrackChapter {
            start_ms: parse_vorbis_time(value)?,
            title: tag.get(&format!("{key}NAME")).unwrap_or_default().to_owned(),
          })
        })
        .collect()
    }
  };
  chapters.sort_by_key(|chapter| chapter.start_ms);
  Ok(chapters)
}

pub(super) fn write(path: &Path, chapters: &Chapters) -> AppResult<()> {
  let format =
    format(path).ok_or_else(|| AppError::SongFile("This format does not support editing chapters in Aio.".into()))?;
  let original = fs::canonicalize(path).map_err(|error| unchangeable(path, error))?;
  let metadata = fs::metadata(&original).map_err(|error| unchangeable(path, error))?;
  let modified = metadata.modified().map_err(|error| unchangeable(path, error))?;
  let parent = original
    .parent()
    .ok_or_else(|| unchangeable(path, "The file has no parent directory."))?;
  let copy = tempfile::NamedTempFile::new_in(parent).map_err(|error| unchangeable(path, error))?;
  fs::copy(&original, copy.path()).map_err(|error| unchangeable(path, error))?;

  match format {
    Format::Mp3 => write_id3(copy.path(), chapters),
    Format::Mp4 => write_mp4(copy.path(), chapters.entries()),
    Format::Vorbis => write_vorbis(copy.path(), chapters.entries()),
  }?;

  if read_as(copy.path(), format)? != chapters.entries() {
    return Err(unchangeable(path, "The saved chapters could not be verified."));
  }

  #[cfg(windows)]
  {
    use std::os::windows::fs::FileTimesExt;
    if let Ok(created) = metadata.created() {
      copy
        .as_file()
        .set_times(fs::FileTimes::new().set_created(created))
        .map_err(|error| unchangeable(path, error))?;
    }
  }
  copy.as_file().sync_all().map_err(|error| unchangeable(path, error))?;
  let current = fs::metadata(&original).map_err(|error| unchangeable(path, error))?;
  if current.len() != metadata.len() || current.modified().ok() != Some(modified) {
    return Err(unchangeable(
      path,
      "The file changed while the chapters were being saved.",
    ));
  }
  copy.persist(original).map_err(|error| unchangeable(path, error))?;
  Ok(())
}

fn tag(path: &Path, kind: TagType) -> AppResult<Option<lofty::tag::Tag>> {
  let file = fs::File::open(path).map_err(|error| unchangeable(path, error))?;
  let mut tagged = Probe::new(std::io::BufReader::new(file))
    .guess_file_type()
    .map_err(|error| unchangeable(path, error))?
    .options(ParseOptions::new().read_properties(false))
    .read()
    .map_err(|error| unchangeable(path, error))?;
  Ok(tagged.remove(kind))
}

fn id3(path: &Path) -> AppResult<Id3v2Tag> {
  Ok(tag(path, TagType::Id3v2)?.map(Id3v2Tag::from).unwrap_or_default())
}

fn vorbis(path: &Path) -> AppResult<VorbisComments> {
  Ok(
    tag(path, TagType::VorbisComments)?
      .map(VorbisComments::from)
      .unwrap_or_default(),
  )
}

fn write_id3(path: &Path, chapters: &Chapters) -> AppResult<()> {
  if chapters.entries().len() > usize::from(u8::MAX) {
    return Err(unchangeable(path, "MP3 supports up to 255 chapters in this editor."));
  }
  let mut tag = id3(path)?;
  tag.retain(|frame| !matches!(frame.id().as_str(), "CHAP" | "CTOC"));
  let mut ids = Vec::new();
  for (index, (chapter, end_ms)) in chapters.ranges().enumerate() {
    let id = format!("ch{}", index + 1);
    let mut children = FrameList::new();
    if !chapter.title.is_empty() {
      children.insert(Frame::Text(TextInformationFrame::new(
        FrameId::Valid(Cow::Borrowed("TIT2")),
        lofty::TextEncoding::UTF8,
        chapter.title.clone(),
      )));
    }
    tag.insert(Frame::Chapter(ChapterFrame::new(
      id.clone(),
      chapter.start_ms..end_ms,
      u32::MAX..u32::MAX,
      children,
    )));
    ids.push(Cow::Owned(id));
  }
  if !ids.is_empty() {
    tag.insert(Frame::TableOfContents(ChapterTableOfContentsFrame::new(
      "toc",
      CtocFlags {
        top_level: true,
        ordered: true,
      },
      ids,
      FrameList::new(),
    )));
  }
  let options = WriteOptions::default().use_id3v23(tag.original_version() == Id3v2Version::V3);
  tag
    .save_to_path(path, options)
    .map_err(|error| unchangeable(path, error))
}

fn write_mp4(path: &Path, chapters: &[TrackChapter]) -> AppResult<()> {
  if chapters.len() > usize::from(u8::MAX) || chapters.iter().any(|entry| entry.title.len() > usize::from(u8::MAX)) {
    return Err(unchangeable(
      path,
      "M4A/M4B supports up to 255 chapters and 255 UTF-8 bytes per chapter title.",
    ));
  }
  let mut tag = mp4ameta::Tag::default();
  tag.chapter_list_mut().extend(chapters.iter().map(|chapter| {
    mp4ameta::Chapter::new(
      Duration::from_millis(u64::from(chapter.start_ms)),
      chapter.title.clone(),
    )
  }));
  let config = mp4ameta::WriteConfig {
    write_meta_items: false,
    write_chapter_list: true,
    write_chapter_track: true,
    chpl_timescale: mp4ameta::ChplTimescale::DEFAULT,
  };
  tag
    .write_with_path(path, &config)
    .map_err(|error| unchangeable(path, error))
}

fn write_vorbis(path: &Path, chapters: &[TrackChapter]) -> AppResult<()> {
  if chapters.len() > 999 {
    return Err(unchangeable(path, "This format supports up to 999 chapters."));
  }
  let mut tag = vorbis(path)?;
  let keys: Vec<_> = tag
    .items()
    .filter(|(key, _)| vorbis_key(key).is_some())
    .map(|(key, _)| key.to_owned())
    .collect();
  for key in keys {
    tag.remove(&key).for_each(drop);
  }
  for (index, chapter) in chapters.iter().enumerate() {
    let key = format!("CHAPTER{:03}", index + 1);
    let ms = chapter.start_ms;
    tag.insert(
      key.clone(),
      format!(
        "{:02}:{:02}:{:02}.{:03}",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
      ),
    );
    if !chapter.title.is_empty() {
      tag.insert(format!("{key}NAME"), chapter.title.clone());
    }
  }
  tag
    .save_to_path(path, WriteOptions::default())
    .map_err(|error| unchangeable(path, error))
}

fn vorbis_key(key: &str) -> Option<(&str, bool)> {
  let suffix = key.get(7..)?;
  if !key.get(..7)?.eq_ignore_ascii_case("CHAPTER") {
    return None;
  }
  let number = suffix.get(..3)?;
  if !number.bytes().all(|byte| byte.is_ascii_digit()) {
    return None;
  }
  match suffix.get(3..)? {
    "" => Some((number, false)),
    name if name.eq_ignore_ascii_case("NAME") => Some((number, true)),
    _ => None,
  }
}

fn parse_vorbis_time(value: &str) -> Option<u32> {
  let (hours, rest) = value.split_once(':')?;
  let (minutes, rest) = rest.split_once(':')?;
  let (seconds, millis) = rest.split_once('.')?;
  let hours: u64 = hours.parse().ok()?;
  let minutes: u64 = minutes.parse().ok()?;
  let seconds: u64 = seconds.parse().ok()?;
  let millis: u64 = millis.parse().ok()?;
  if minutes >= 60 || seconds >= 60 || millis >= 1000 || hours > u64::from(u32::MAX) / 3_600_000 {
    return None;
  }
  u32::try_from(hours * 3_600_000 + minutes * 60_000 + seconds * 1000 + millis).ok()
}

#[cfg(test)]
mod tests {
  use std::process::Command;

  use lofty::file::TaggedFileExt;
  use lofty::tag::Accessor;

  use super::*;

  #[test]
  #[ignore = "requires FFmpeg on PATH"]
  fn chapters_round_trip_on_generated_audio() {
    let temp = tempfile::tempdir().unwrap();
    for (extension, codec) in [
      ("mp3", "libmp3lame"),
      ("m4a", "aac"),
      ("m4b", "aac"),
      ("flac", "flac"),
      ("ogg", "libvorbis"),
      ("oga", "libvorbis"),
      ("opus", "libopus"),
    ] {
      let path = temp.path().join(format!("chapters.{extension}"));
      let output = Command::new("ffmpeg")
        .args([
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=440:duration=2",
          "-metadata",
          "title=Original title",
          "-c:a",
          codec,
          "-f",
          match extension {
            "m4a" | "m4b" => "ipod",
            "oga" => "ogg",
            _ => extension,
          },
        ])
        .arg(&path)
        .output()
        .unwrap();
      assert!(
        output.status.success(),
        "{extension}: {}",
        String::from_utf8_lossy(&output.stderr)
      );
      let before = audio_hash(&path);
      assert_eq!(read(&path).unwrap().unwrap(), Vec::new());

      for entries in [
        vec![
          TrackChapter {
            start_ms: 123,
            title: "Вступление".into(),
          },
          TrackChapter {
            start_ms: 1027,
            title: "Chorus = #2".into(),
          },
          TrackChapter {
            start_ms: 1500,
            title: String::new(),
          },
        ],
        vec![TrackChapter {
          start_ms: 421,
          title: "New chapter".into(),
        }],
        vec![],
      ] {
        let chapters = Chapters::new(entries.clone(), 2000).unwrap();
        write(&path, &chapters).unwrap_or_else(|error| panic!("{extension}: {error}"));
        assert_eq!(read(&path).unwrap().unwrap(), entries, "{extension}");
        assert_eq!(audio_hash(&path), before, "{extension}");
        let tagged = Probe::open(&path).unwrap().guess_file_type().unwrap().read().unwrap();
        assert_eq!(
          tagged.primary_tag().unwrap().title().as_deref(),
          Some("Original title"),
          "{extension}"
        );
      }
    }
  }

  fn audio_hash(path: &Path) -> Vec<u8> {
    let output = Command::new("ffmpeg")
      .args(["-v", "error", "-i"])
      .arg(path)
      .args(["-map", "0:a:0", "-c:a", "copy", "-f", "hash", "-"])
      .output()
      .unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    output.stdout
  }
}
