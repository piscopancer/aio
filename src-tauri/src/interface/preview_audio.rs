use std::io;
use std::sync::Arc;

use tauri::http::{Method, Request, Response, StatusCode, header};

use crate::application::ports::AudioPreview;
use crate::infrastructure::preview_audio::{PreviewAudioCache, PreviewBytes};

pub const SCHEME: &str = "aio-preview";

pub fn url(preview: AudioPreview) -> String {
  match preview {
    AudioPreview::Remote(url) => url,
    AudioPreview::Cached(token) if cfg!(any(windows, target_os = "android")) => {
      format!("http://{SCHEME}.localhost/{token}")
    }
    AudioPreview::Cached(token) => format!("{SCHEME}://localhost/{token}"),
  }
}

pub fn serve(cache: Arc<PreviewAudioCache>, request: Request<Vec<u8>>, responder: tauri::UriSchemeResponder) {
  let head = request.method() == Method::HEAD;
  let range = request
    .headers()
    .get(header::RANGE)
    .and_then(|value| value.to_str().ok());
  let token = request.uri().path().trim_start_matches('/');
  let response = match *request.method() {
    Method::GET | Method::HEAD => audio_response(cache.read(token, range, head)),
    _ => Response::builder()
      .status(StatusCode::METHOD_NOT_ALLOWED)
      .body(Vec::new()),
  };
  responder.respond(response.unwrap_or_else(|_| {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = StatusCode::INTERNAL_SERVER_ERROR;
    response
  }));
}

fn audio_response(bytes: io::Result<PreviewBytes>) -> tauri::http::Result<Response<Vec<u8>>> {
  let response = Response::builder()
    .header(header::CONTENT_TYPE, "audio/mp4")
    .header(header::ACCEPT_RANGES, "bytes")
    .header(header::CACHE_CONTROL, "no-store");
  match bytes {
    Ok(PreviewBytes::Missing) => response.status(StatusCode::NOT_FOUND).body(Vec::new()),
    Ok(PreviewBytes::Unsatisfiable { len }) => response
      .status(StatusCode::RANGE_NOT_SATISFIABLE)
      .header(header::CONTENT_RANGE, format!("bytes */{len}"))
      .body(Vec::new()),
    Ok(PreviewBytes::Head { len }) => response.header(header::CONTENT_LENGTH, len).body(Vec::new()),
    Ok(PreviewBytes::Data {
      len,
      start,
      data,
      partial,
    }) => {
      let response = response.header(header::CONTENT_LENGTH, data.len());
      if partial {
        response
          .status(StatusCode::PARTIAL_CONTENT)
          .header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{}/{len}", start + data.len() as u64 - 1),
          )
          .body(data)
      } else {
        response.body(data)
      }
    }
    Err(_) => response.status(StatusCode::BAD_GATEWAY).body(Vec::new()),
  }
}
