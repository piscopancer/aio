//! Tauri IPC: commands in, typed events out, plus the launch flags.

pub mod cli;
pub mod commands;
pub mod discord;
pub mod events;
#[cfg(windows)]
mod file_drag_preview;
#[cfg(windows)]
mod icons;
#[cfg(windows)]
pub mod media_session;
pub mod preview_audio;
#[cfg(windows)]
mod recycle_bin;
pub mod song_link;
#[cfg(windows)]
pub mod taskbar;
#[cfg(windows)]
pub mod tray;
pub mod window;
