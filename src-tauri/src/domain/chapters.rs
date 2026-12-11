use serde::{Deserialize, Serialize};
use specta::Type;

/** One chapter as read from or sent to the file editor. */
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackChapter {
  pub start_ms: u32,
  pub title: String,
}

#[derive(Debug, Clone, thiserror::Error, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ChapterError {
  #[error("The chapter names cannot contain null characters.")]
  NullCharacter,
  #[error("Each chapter must start before the end of the song.")]
  OutsideTrack,
  #[error("Chapters must have distinct times in playback order.")]
  Order,
}

/** The ordered, validated chapters to write to one audio file. */
pub struct Chapters {
  entries: Vec<TrackChapter>,
  duration_ms: u32,
}

impl Chapters {
  pub fn new(mut entries: Vec<TrackChapter>, duration_ms: u32) -> Result<Self, ChapterError> {
    for chapter in &mut entries {
      chapter.title = chapter.title.trim().to_owned();
      if chapter.title.contains('\0') {
        return Err(ChapterError::NullCharacter);
      }
      if chapter.start_ms >= duration_ms {
        return Err(ChapterError::OutsideTrack);
      }
    }
    if entries.windows(2).any(|pair| pair[0].start_ms >= pair[1].start_ms) {
      return Err(ChapterError::Order);
    }
    Ok(Self { entries, duration_ms })
  }

  pub fn entries(&self) -> &[TrackChapter] {
    &self.entries
  }

  pub fn ranges(&self) -> impl Iterator<Item = (&TrackChapter, u32)> {
    self.entries.iter().enumerate().map(|(index, chapter)| {
      let end_ms = self
        .entries
        .get(index + 1)
        .map_or(self.duration_ms, |next| next.start_ms);
      (chapter, end_ms)
    })
  }
}
