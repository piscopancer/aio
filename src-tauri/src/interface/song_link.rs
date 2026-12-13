use std::sync::Mutex;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;
use url::Url;

use crate::application::views::Track;
use crate::interface::events::SongLinkReceived;

const LAUNCH_PAGE: &str = "https://piscopancer.github.io/aio/";
const DISCORD_URL_LIMIT: usize = 512;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SongLink {
  pub title: String,
  pub artists: Vec<String>,
  pub duration_ms: Option<u32>,
}

impl SongLink {
  pub fn from_track(track: &Track) -> Self {
    Self {
      title: track.title.clone(),
      artists: track.artists.iter().map(|artist| artist.name.clone()).collect(),
      duration_ms: (track.duration_ms > 0).then_some(track.duration_ms),
    }
  }

  pub fn discord_url(&self) -> Option<String> {
    if !self.valid() {
      return None;
    }
    let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(self).ok()?);
    let url = format!("{LAUNCH_PAGE}#{payload}");
    (url.len() <= DISCORD_URL_LIMIT).then_some(url)
  }

  pub fn parse(arg: &str) -> Option<Self> {
    if arg.len() > DISCORD_URL_LIMIT {
      return None;
    }
    let url = Url::parse(arg).ok()?;
    if url.scheme() != "aio"
      || url.host_str() != Some("listen")
      || !matches!(url.path(), "" | "/")
      || !url.username().is_empty()
      || url.password().is_some()
      || url.port().is_some()
      || url.query().is_some()
    {
      return None;
    }
    let data = URL_SAFE_NO_PAD.decode(url.fragment()?).ok()?;
    let song: Self = serde_json::from_slice(&data).ok()?;
    song.valid().then_some(song)
  }

  fn valid(&self) -> bool {
    !self.title.trim().is_empty() && self.artists.iter().any(|artist| !artist.trim().is_empty())
  }
}

/// Keeps launches that arrive while the window is still loading.
#[derive(Default)]
pub struct PendingSongLinks(Mutex<Vec<SongLink>>);

impl PendingSongLinks {
  pub fn new(initial: Option<SongLink>) -> Self {
    Self(Mutex::new(initial.into_iter().collect()))
  }

  pub fn receive(app: &AppHandle, song: SongLink) {
    app
      .state::<Self>()
      .0
      .lock()
      .unwrap_or_else(|error| error.into_inner())
      .push(song);
    let _ = SongLinkReceived.emit(app);
  }
}

#[tauri::command]
#[specta::specta]
pub fn take_song_links(pending: State<'_, PendingSongLinks>) -> Vec<SongLink> {
  std::mem::take(&mut *pending.0.lock().unwrap_or_else(|error| error.into_inner()))
}

#[tauri::command]
#[specta::specta]
pub fn reveal_for_song_search(app: AppHandle) {
  super::window::reveal(&app);
}
