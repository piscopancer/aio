//! Adapters to SQLite, the file system, the sound device and the download tools that implement the application ports.

pub mod audio;
mod audio_file_info;
pub(crate) mod chapters;
pub mod covers;
mod fader;
#[cfg(windows)]
pub mod file_drag;
pub mod files;
pub mod folder_monitor;
pub mod lrclib;
pub mod media;
pub mod oklch;
pub mod opus;
pub mod preview_audio;
mod schema;
pub mod sqlite;
pub mod song_sources;
mod spotify;
pub mod tag_sources;
pub mod tools;
#[cfg(feature = "transcription")]
pub mod transcription;
