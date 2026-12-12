use std::collections::{BTreeMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use ring::hmac;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use super::tools::fetch_error;
use crate::application::error::{AppError, AppResult};
use crate::application::views::{FoundPlaylist, PlaylistPreview, PlaylistSong, SpotifyProfile};
use crate::domain::download::{PlaylistLink, SongLink};

const WEB: &str = "https://open.spotify.com";
const WEB_PLAYER: &str = "https://open.spotifycdn.com/cdn/build/web-player/web-player.";
// Published web-player guest protocol versions. This request carries no Spotify link or account information.
const GUEST_VERSIONS: &str =
  "https://code.thetadev.de/ThetaDev/spotify-secrets/raw/branch/main/secrets/secretDict.json";
const PROFILE_API: &str = "https://spclient.wg.spotify.com/user-profile-view/v3/profile";
const PLAYLIST_API: &str = "https://api-partner.spotify.com/pathfinder/v1/query";
const PROFILE_PAGE: &str = "50";
const PLAYLIST_PAGE: u32 = 100;
const DESKTOP_AGENT: &str =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36";

pub(super) struct SpotifyCatalog {
  http: ureq::Agent,
  guest: Mutex<Option<Arc<Guest>>>,
}

struct Guest {
  authorization: String,
  client_token: String,
  version: String,
  expires_ms: u64,
  playlist_hash: OnceLock<String>,
  bundle_url: Option<String>,
}

impl SpotifyCatalog {
  pub(super) fn new() -> Self {
    let http = ureq::Agent::config_builder()
      .user_agent(DESKTOP_AGENT)
      .timeout_global(Some(Duration::from_secs(12)))
      .build()
      .into();
    Self {
      http,
      guest: Mutex::new(None),
    }
  }

  fn guest(&self) -> AppResult<Arc<Guest>> {
    let mut cached = self.guest.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(guest) = cached
      .as_ref()
      .filter(|guest| guest.expires_ms > now_ms().saturating_add(30_000))
    {
      return Ok(Arc::clone(guest));
    }
    let guest = Arc::new(self.open_guest()?);
    *cached = Some(Arc::clone(&guest));
    Ok(guest)
  }

  fn open_guest(&self) -> AppResult<Guest> {
    let page = self.http.get(WEB).call().map_err(fetch_error)?;
    let cookie = page
      .headers()
      .get_all("set-cookie")
      .iter()
      .filter_map(|value| value.to_str().ok())
      .find_map(|value| value.split(';').next().filter(|value| value.starts_with("sp_t=")))
      .ok_or_else(guest_unavailable)?
      .to_owned();
    let html = page.into_body().read_to_string().map_err(fetch_error)?;
    let config = embedded_json(&html, "appServerConfig")?;
    let version = config["clientVersion"].as_str().ok_or_else(guest_unavailable)?;
    let versions: BTreeMap<u32, Vec<u8>> = read_json(self.http.get(GUEST_VERSIONS).call())?;
    let (key_version, key) = versions.last_key_value().ok_or_else(guest_unavailable)?;
    let code = guest_code(key);
    let token: Value = read_json(
      self
        .http
        .get(&format!("{WEB}/api/token"))
        .header("Cookie", cookie.as_str())
        .header("Referer", WEB)
        .query("reason", "init")
        .query("productType", "web-player")
        .query("totp", &code)
        .query("totpVer", key_version.to_string())
        .query("totpServer", &code)
        .call(),
    )?;
    let access = token["accessToken"].as_str().ok_or_else(guest_unavailable)?;
    let client_id = token["clientId"].as_str().ok_or_else(guest_unavailable)?;
    let expires_ms = token["accessTokenExpirationTimestampMs"]
      .as_u64()
      .ok_or_else(guest_unavailable)?;
    let client: Value = read_json(
      self
        .http
        .post("https://clienttoken.spotify.com/v1/clienttoken")
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .send(
          json!({ "client_data": {
            "client_version": version, "client_id": client_id, "js_sdk_data": {
              "device_brand": "unknown", "device_model": "unknown", "os": "windows", "os_version": "NT 10.0",
              "device_id": cookie.trim_start_matches("sp_t="), "device_type": "computer"
            }
          }})
          .to_string(),
        ),
    )?;
    Ok(Guest {
      authorization: format!("Bearer {access}"),
      client_token: client
        .pointer("/granted_token/token")
        .and_then(Value::as_str)
        .ok_or_else(guest_unavailable)?
        .to_owned(),
      version: version.to_owned(),
      expires_ms,
      bundle_url: html
        .split('"')
        .find(|part| part.starts_with(WEB_PLAYER) && part.ends_with(".js"))
        .map(str::to_owned),
      playlist_hash: OnceLock::new(),
    })
  }

  pub(super) fn profile(&self, id: &str) -> AppResult<SpotifyProfile> {
    let guest = self.guest_profile(id);
    if matches!(&guest, Ok(profile) if profile.playlists.len() >= profile.playlist_count as usize) {
      return guest;
    }
    match (guest, self.public_profile(id)) {
      (Ok(guest), Ok(page)) if page.playlists.len() > guest.playlists.len() => Ok(SpotifyProfile {
        playlists: page.playlists,
        ..guest
      }),
      (Ok(guest), _) => Ok(guest),
      (Err(_), page) => page,
    }
  }

  fn guest_profile(&self, id: &str) -> AppResult<SpotifyProfile> {
    let guest = self.guest()?;
    let url = format!("{PROFILE_API}/{id}");
    let data: Value = read_json(
      self
        .http
        .get(&url)
        .header("Authorization", guest.authorization.as_str())
        .header("Client-Token", guest.client_token.as_str())
        .header("Spotify-App-Version", guest.version.as_str())
        .query("playlist_limit", PROFILE_PAGE)
        .query("artist_limit", "0")
        .query("episode_limit", "0")
        .call(),
    )?;
    let name = text(&data["name"]).ok_or_else(profile_unavailable)?;
    let total = number(&data["total_public_playlists_count"]).ok_or_else(profile_unavailable)?;
    let mut playlists = Vec::new();
    let mut seen = HashSet::new();
    let mut offset = 0;
    let mut page = data["public_playlists"].as_array().cloned().unwrap_or_default();
    loop {
      offset += page.len();
      playlists.extend(page.iter().filter_map(|entry| {
        let playlist = profile_playlist(&entry["uri"], &entry["name"], &entry["owner_name"], &entry["image_url"])?;
        seen.insert(playlist.url.clone()).then_some(playlist)
      }));
      if offset >= total as usize {
        break;
      }
      let next = read_json::<Value>(
        self
          .http
          .get(&format!("{url}/playlists"))
          .header("Authorization", guest.authorization.as_str())
          .header("Client-Token", guest.client_token.as_str())
          .header("Spotify-App-Version", guest.version.as_str())
          .query("offset", offset.to_string())
          .query("limit", PROFILE_PAGE)
          .call(),
      );
      let Some(next) = next
        .ok()
        .and_then(|mut data| data["public_playlists"].take().as_array().cloned())
      else {
        break;
      };
      if next.is_empty() {
        break;
      }
      page = next;
    }
    if playlists.is_empty() && total > 0 {
      return Err(profile_unavailable());
    }
    Ok(SpotifyProfile {
      name,
      image_url: text(&data["image_url"]),
      playlist_count: total,
      playlists,
    })
  }

  fn public_profile(&self, id: &str) -> AppResult<SpotifyProfile> {
    let html = self
      .http
      .get(&format!("{WEB}/user/{id}"))
      .call()
      .map_err(fetch_error)?
      .into_body()
      .read_to_string()
      .map_err(fetch_error)?;
    let state = embedded_json(&html, "initialState")?;
    let profile = &state["entities"]["items"][format!("spotify:user:{id}")];
    let published = &profile["publicPlaylistsV2"];
    let playlists = published["items"]
      .as_array()
      .ok_or_else(profile_unavailable)?
      .iter()
      .filter_map(|entry| {
        let item = &entry["data"];
        profile_playlist(
          &item["uri"],
          &item["name"],
          &profile["name"],
          &item["images"]["items"][0]["sources"][0]["url"],
        )
      })
      .collect();
    Ok(SpotifyProfile {
      name: text(&profile["name"]).ok_or_else(profile_unavailable)?,
      image_url: text(&profile["avatar"]["sources"][0]["url"]),
      playlist_count: number(&published["totalCount"]).ok_or_else(profile_unavailable)?,
      playlists,
    })
  }

  pub(super) fn playlist(&self, id: &str) -> AppResult<PlaylistPreview> {
    let guest = self.guest()?;
    let hash = self.playlist_hash(&guest)?;
    let mut initial = self.playlist_page(&guest, hash, id, 0)?;
    let total = number(&initial["content"]["totalCount"]).ok_or_else(playlist_unavailable)?;
    let mut entries = take_items(&mut initial).ok_or_else(playlist_unavailable)?;
    while entries.len() < total as usize {
      let more = self
        .playlist_page(&guest, hash, id, entries.len())
        .ok()
        .and_then(|mut page| take_items(&mut page));
      let Some(more) = more.filter(|items| !items.is_empty()) else {
        break;
      };
      entries.extend(more);
    }
    let received = u32::try_from(entries.len()).unwrap_or(u32::MAX);
    let mut seen = HashSet::new();
    let songs: Vec<_> = entries
      .iter()
      .filter_map(playlist_song)
      .filter(|song| seen.insert(song.url.clone()))
      .collect();
    Ok(PlaylistPreview {
      title: text(&initial["name"]).ok_or_else(playlist_unavailable)?,
      cover_url: text(&initial["images"]["items"][0]["sources"][0]["url"]),
      skipped: received.saturating_sub(songs.len() as u32),
      limit: (received < total).then_some(received),
      total: Some(total),
      songs,
    })
  }

  fn playlist_hash<'a>(&self, guest: &'a Guest) -> AppResult<&'a str> {
    if let Some(hash) = guest.playlist_hash.get() {
      return Ok(hash);
    }
    let url = guest.bundle_url.as_ref().ok_or_else(playlist_unavailable)?;
    let script = self
      .http
      .get(url)
      .call()
      .map_err(fetch_error)?
      .into_body()
      .read_to_string()
      .map_err(fetch_error)?;
    let hash = script
      .split_once(r#""fetchPlaylist","query",""#)
      .and_then(|(_, tail)| tail.split('"').next())
      .filter(|value| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
      .ok_or_else(playlist_unavailable)?;
    Ok(guest.playlist_hash.get_or_init(|| hash.to_owned()))
  }

  fn playlist_page(&self, guest: &Guest, hash: &str, id: &str, offset: usize) -> AppResult<Value> {
    let variables = json!({"uri": format!("spotify:playlist:{id}"), "limit": PLAYLIST_PAGE, "offset": offset,
      "enableWatchFeedEntrypoint": false});
    let extensions = json!({"persistedQuery": {"version": 1, "sha256Hash": hash}});
    let mut result: Value = read_json(
      self
        .http
        .post(PLAYLIST_API)
        .header("Authorization", guest.authorization.as_str())
        .header("Client-Token", guest.client_token.as_str())
        .header("Spotify-App-Version", guest.version.as_str())
        .header("Content-Type", "application/json;charset=UTF-8")
        .query("operationName", "fetchPlaylist")
        .query("variables", variables.to_string())
        .query("extensions", extensions.to_string())
        .send_empty(),
    )?;
    result
      .pointer_mut("/data/playlistV2")
      .filter(|item| item.is_object())
      .map(Value::take)
      .ok_or_else(playlist_unavailable)
  }

  pub(super) fn playlist_total(&self, id: &str) -> Option<u32> {
    let html = self
      .http
      .get(&format!("{WEB}/playlist/{id}"))
      .call()
      .ok()?
      .into_body()
      .read_to_string()
      .ok()?;
    let (_, after) = html.split_once(r#"property="music:song_count" content=""#)?;
    after.split('"').next()?.parse().ok()
  }
}

fn profile_playlist(uri: &Value, name: &Value, author: &Value, cover: &Value) -> Option<FoundPlaylist> {
  let PlaylistLink::Spotify(id) = PlaylistLink::parse(uri.as_str()?).ok()? else {
    return None;
  };
  Some(FoundPlaylist {
    url: format!("{WEB}/playlist/{id}"),
    title: text(name)?,
    author: text(author),
    cover_url: text(cover),
    track_count: None,
  })
}

fn playlist_song(entry: &Value) -> Option<PlaylistSong> {
  let track = &entry["itemV2"]["data"];
  let uri = track["uri"].as_str()?.strip_prefix("spotify:track:")?;
  let url = SongLink::parse(&format!("spotify:track:{uri}")).ok()?.url();
  let album = &track["albumOfTrack"];
  Some(PlaylistSong {
    url,
    title: text(&track["name"])?,
    artists: track["artists"]["items"]
      .as_array()
      .into_iter()
      .flatten()
      .filter_map(|artist| text(&artist["profile"]["name"]))
      .collect(),
    album: text(&album["name"]),
    duration_ms: number(&track["trackDuration"]["totalMilliseconds"]),
    cover_url: text(&album["coverArt"]["sources"][0]["url"]),
  })
}

fn take_items(playlist: &mut Value) -> Option<Vec<Value>> {
  match playlist["content"]["items"].take() {
    Value::Array(items) => Some(items),
    _ => None,
  }
}

fn embedded_json(html: &str, id: &str) -> AppResult<Value> {
  let marker = format!(r#"<script id="{id}" type="text/plain">"#);
  let contents = html
    .split_once(&marker)
    .and_then(|(_, tail)| tail.split_once("</script>"))
    .map(|(data, _)| data)
    .ok_or_else(guest_unavailable)?;
  let data = STANDARD.decode(contents.trim()).map_err(fetch_error)?;
  serde_json::from_slice(&data).map_err(fetch_error)
}

fn guest_code(key: &[u8]) -> String {
  let key: String = key
    .iter()
    .enumerate()
    .map(|(index, byte)| (byte ^ (index % 33 + 9) as u8).to_string())
    .collect();
  let key = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, key.as_bytes());
  let signed = hmac::sign(&key, &(now_ms() / 30_000).to_be_bytes());
  let bytes = signed.as_ref();
  let offset = usize::from(bytes[bytes.len() - 1] & 15);
  let binary =
    u32::from_be_bytes([bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]]) & 0x7fff_ffff;
  format!("{:06}", binary % 1_000_000)
}

fn now_ms() -> u64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .unwrap_or_default()
    .as_millis() as u64
}

fn read_json<T: DeserializeOwned>(response: Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> AppResult<T> {
  let text = response
    .map_err(fetch_error)?
    .into_body()
    .read_to_string()
    .map_err(fetch_error)?;
  serde_json::from_str(&text).map_err(fetch_error)
}

fn number(value: &Value) -> Option<u32> {
  value.as_u64().and_then(|value| u32::try_from(value).ok())
}

fn text(value: &Value) -> Option<String> {
  value
    .as_str()
    .map(str::trim)
    .filter(|value| !value.is_empty())
    .map(str::to_owned)
}

fn guest_unavailable() -> AppError {
  AppError::Fetch("Spotify's public connection is unavailable".into())
}

fn profile_unavailable() -> AppError {
  AppError::Fetch("This Spotify profile is unavailable".into())
}

fn playlist_unavailable() -> AppError {
  AppError::Fetch("This playlist is unavailable".into())
}
