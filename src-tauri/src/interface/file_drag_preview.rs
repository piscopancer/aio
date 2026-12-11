use std::future::Future;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use image::imageops::{FilterType, overlay};
use image::{DynamicImage, Rgba, RgbaImage};
use tauri::async_runtime::Mutex as AsyncMutex;
use tauri::scope::fs::Scope;

use crate::application::error::AppResult;

use super::commands::{DragArtwork, DragArtworkKind};
use super::icons::coverage;

const SIDE: u32 = 64;
const MAX_COVERS: usize = 4;
const BACKGROUND: Rgba<u8> = Rgba([31, 31, 31, 255]);

pub(super) struct PreparedDrag {
  pub paths: Vec<PathBuf>,
  preview: AsyncMutex<Option<RgbaImage>>,
}

impl PreparedDrag {
  pub(super) fn new(paths: Vec<PathBuf>) -> Self {
    Self { paths, preview: AsyncMutex::default() }
  }

  pub(super) async fn get_or_render_preview(
    &self,
    render: impl Future<Output = AppResult<RgbaImage>>,
  ) -> AppResult<RgbaImage> {
    let mut preview = self.preview.lock().await;
    if let Some(image) = preview.as_ref() {
      return Ok(image.clone());
    }
    let image = render.await?;
    *preview = Some(image.clone());
    Ok(image)
  }
}

type PendingPaths = Arc<AsyncMutex<Option<Arc<PreparedDrag>>>>;

/// Shares drag preparation between the source's prefetch and the drag itself.
#[derive(Default)]
pub(crate) struct DragPreparation(Mutex<Option<(String, PendingPaths)>>);

impl DragPreparation {
  fn pending_paths(&self, gesture: &str) -> PendingPaths {
    let mut latest = self.0.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((id, pending)) = latest.as_ref()
      && id == gesture
    {
      return Arc::clone(pending);
    }
    let pending = PendingPaths::default();
    *latest = Some((gesture.to_owned(), Arc::clone(&pending)));
    pending
  }

  pub(super) async fn get_or_prepare_paths(
    &self,
    gesture: Option<&str>,
    prepare: impl Future<Output = AppResult<PreparedDrag>>,
  ) -> AppResult<Arc<PreparedDrag>> {
    let Some(gesture) = gesture else {
      return prepare.await.map(Arc::new);
    };
    let pending = self.pending_paths(gesture);
    let mut data = pending.lock().await;
    if let Some(data) = data.as_ref() {
      return Ok(Arc::clone(data));
    }
    let prepared = Arc::new(prepare.await?);
    *data = Some(Arc::clone(&prepared));
    Ok(prepared)
  }
}

pub(super) fn render(artwork: DragArtwork, scope: &Scope) -> RgbaImage {
  let covers = artwork
    .covers
    .iter()
    .take(MAX_COVERS)
    .map(|path| scope.is_allowed(path).then(|| image::open(path).ok()).flatten());
  compose(artwork.kind, artwork.grid, covers)
}

pub(super) fn render_loaded(artwork: &DragArtwork, pixels: &[String]) -> Option<RgbaImage> {
  if pixels.is_empty() || pixels.len() != artwork.covers.len().min(MAX_COVERS) {
    return None;
  }
  let covers = pixels.iter().map(|pixels| {
    const BYTES: usize = SIDE as usize * SIDE as usize * 4;
    if Some(pixels.len()) != base64::encoded_len(BYTES, true) {
      return None;
    }
    let rgba = STANDARD.decode(pixels).ok()?;
    if rgba.len() != BYTES {
      return None;
    }
    RgbaImage::from_raw(SIDE, SIDE, rgba).map(DynamicImage::ImageRgba8)
  });
  let covers = covers.collect::<Option<Vec<_>>>()?;
  Some(compose(artwork.kind, artwork.grid, covers.into_iter().map(Some)))
}

fn compose(kind: DragArtworkKind, grid: bool, covers: impl Iterator<Item = Option<DynamicImage>>) -> RgbaImage {
  if grid {
    let mut preview = RgbaImage::from_pixel(SIDE, SIDE, BACKGROUND);
    let tile = SIDE / 2;
    let mut has_cover = false;
    for (index, cover) in (0u32..).zip(covers) {
      if let Some(cover) = cover {
        let tile_image = cover.resize_to_fill(tile, tile, FilterType::Triangle).into_rgba8();
        overlay(&mut preview, &tile_image, i64::from(index % 2 * tile), i64::from(index / 2 * tile));
        has_cover = true;
      }
    }
    if has_cover {
      return preview;
    }
  } else {
    let mut covers = covers.flatten().peekable();
    if let Some(first) = covers.next() {
      if matches!(kind, DragArtworkKind::Genre) && covers.peek().is_some() {
        let mut preview = RgbaImage::from_pixel(SIDE, SIDE, BACKGROUND);
        let offsets = [(1, 12), (21, 12), (11, 10)];
        for (cover, (x, y)) in std::iter::once(first).chain(covers).zip(offsets) {
          let tile = cover.resize_to_fill(42, 42, FilterType::Triangle).into_rgba8();
          overlay(&mut preview, &tile, x, y);
        }
        return preview;
      }
      return first.resize_to_fill(SIDE, SIDE, FilterType::Triangle).into_rgba8();
    }
  }
  fallback_preview(kind)
}

pub(super) fn fallback_preview(kind: DragArtworkKind) -> RgbaImage {
  static TRACK: OnceLock<RgbaImage> = OnceLock::new();
  static ALBUM: OnceLock<RgbaImage> = OnceLock::new();
  static ARTIST: OnceLock<RgbaImage> = OnceLock::new();
  static PLAYLIST: OnceLock<RgbaImage> = OnceLock::new();
  let preview = match kind {
    DragArtworkKind::Track | DragArtworkKind::Genre => &TRACK,
    DragArtworkKind::Album => &ALBUM,
    DragArtworkKind::Artist => &ARTIST,
    DragArtworkKind::Playlist => &PLAYLIST,
  };
  preview.get_or_init(|| fallback_icon(kind)).clone()
}

// The icon paths below are from Lucide Icons (ISC).
// Copyright (c) 2026 Lucide Icons and Contributors
//
// Permission to use, copy, modify, and/or distribute this software for any
// purpose with or without fee is hereby granted, provided that the above
// copyright notice and this permission notice appear in all copies.
//
// THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
// WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
// MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
// ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
// WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
// ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
// OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
fn fallback_icon(kind: DragArtworkKind) -> RgbaImage {
  const ICON_SIDE: u32 = 26;
  let paths = match kind {
    DragArtworkKind::Track | DragArtworkKind::Genre => {
      r#"<path d="m19 6-5.2-3.9a.5.5 0 0 0-.8.4V18"/><circle cx="9" cy="18" r="4"/>"#
    }
    DragArtworkKind::Album => {
      r#"<circle cx="12" cy="12" r="10"/><path d="M6 12c0-1.7.7-3.2 1.8-4.2"/><circle cx="12" cy="12" r="2"/><path d="M18 12c0 1.7-.7 3.2-1.8 4.2"/>"#
    }
    DragArtworkKind::Artist => {
      r#"<path d="m11 7.601-5.994 8.19a1 1 0 0 0 .1 1.298l.817.818a1 1 0 0 0 1.314.087L15.09 12"/><path d="M16.5 21.174C15.5 20.5 14.372 20 13 20c-2.058 0-3.928 2.356-6 2-2.072-.356-2.775-3.369-1.5-4.5"/><circle cx="16" cy="7" r="5"/>"#
    }
    DragArtworkKind::Playlist => {
      r#"<path d="M16 5H3M11 12H3M11 19H3M21 16V5"/><circle cx="18" cy="16" r="3"/>"#
    }
  };
  let svg = format!(
    r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">{paths}</svg>"#
  );
  let mut preview = RgbaImage::from_pixel(SIDE, SIDE, BACKGROUND);
  if let Some(alpha) = coverage(svg.as_bytes(), ICON_SIDE) {
    let mut icon = RgbaImage::new(ICON_SIDE, ICON_SIDE);
    for (pixel, alpha) in icon.pixels_mut().zip(alpha) {
      *pixel = Rgba([205, 205, 205, alpha]);
    }
    let inset = i64::from((SIDE - ICON_SIDE) / 2);
    overlay(&mut preview, &icon, inset, inset);
  }
  preview
}
