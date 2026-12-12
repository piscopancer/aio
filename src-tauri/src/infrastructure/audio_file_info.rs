use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Cursor};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;

use lofty::file::{AudioFile as _, FileType, TaggedFile, TaggedFileExt as _};
use lofty::picture::Picture;
use lofty::tag::ItemKey;
use serde::Deserialize;

use super::files::{audio_extension, displayed_picture, duration_ms};
use super::tools::{ToolKit, command};
use crate::application::views::{
  AudioBitrateMode, AudioCompression, AudioStreamInfo, EmbeddedCoverInfo, TrackFileInfo,
};
use crate::domain::chapters::TrackChapter;

pub(super) fn describe(path: &Path, size_bytes: u64, tagged: &TaggedFile, tools: &ToolKit) -> TrackFileInfo {
  let properties = tagged.properties();
  let kind = tagged.file_type();
  let _ffmpeg = tools.use_ffmpeg();
  let executable = tools.ffprobe();
  let probe = executable.as_deref().and_then(|exe| probe_file(exe, path));
  let format = probe.as_ref().and_then(|probe| probe.format.as_ref());
  let audio: Vec<_> = probe
    .iter()
    .flat_map(|probe| &probe.streams)
    .filter(|stream| stream.kind == "audio")
    .collect();
  let default_audio_stream_index = audio
    .iter()
    .find(|stream| stream.disposition.is_default == 1)
    .or_else(|| audio.first())
    .map_or(0, |stream| stream.index);
  let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
  let file_encoder = tag
    .and_then(|tag| tag.get_string(ItemKey::EncoderSoftware))
    .and_then(encoder_name)
    .or_else(|| {
      format
        .and_then(|format| tag_value(&format.tags, "encoder"))
        .and_then(encoder_name)
    });
  let cover = tag
    .and_then(displayed_picture)
    .or_else(|| tagged.tags().iter().find_map(displayed_picture));
  let duration_ms = duration_ms(tagged);
  let describe_stream = |stream: Option<&ProbeStream>| {
    let file_properties = (audio.len() <= 1).then_some(properties);
    let codec = stream
      .and_then(|stream| stream.codec.as_deref())
      .and_then(known_text)
      .or_else(|| file_properties.and_then(|_| native_codec(kind)));
    let compression = codec.and_then(compression);
    let bitrate_mode = match codec {
      Some("mp3") => executable
        .as_deref()
        .zip(stream)
        .and_then(|(exe, stream)| mp3_bitrate_mode(exe, path, stream.index)),
      _ if matches!(compression, Some(AudioCompression::Uncompressed)) => Some(AudioBitrateMode::Constant),
      _ => None,
    };

    AudioStreamInfo {
      index: stream.map_or(0, |stream| stream.index),
      duration_ms: stream
        .and_then(|stream| stream.duration.as_deref())
        .and_then(seconds_to_ms)
        .or_else(|| file_properties.map(|_| duration_ms)),
      bitrate_kbps: stream
        .and_then(|stream| stream.bit_rate.as_deref())
        .and_then(|rate| rate.parse::<u64>().ok())
        .and_then(|rate| u32::try_from(rate.saturating_add(500) / 1_000).ok())
        .filter(|&value| value > 0)
        .or_else(|| {
          file_properties
            .and_then(|properties| properties.audio_bitrate())
            .filter(|&value| value > 0)
        }),
      sample_rate_hz: stream
        .and_then(|stream| stream.sample_rate.as_deref())
        .and_then(positive_number)
        .or_else(|| {
          file_properties
            .and_then(|properties| properties.sample_rate())
            .filter(|&value| value > 0)
        }),
      channels: stream
        .and_then(|stream| stream.channels)
        .filter(|&value| value > 0)
        .or_else(|| {
          file_properties
            .and_then(|properties| properties.channels())
            .filter(|&value| value > 0)
            .map(u32::from)
        }),
      bit_depth: stream
        .and_then(|stream| {
          stream
            .bits_per_raw_sample
            .as_deref()
            .and_then(positive_number)
            .or_else(|| stream.bits_per_sample.filter(|&value| value > 0))
        })
        .or_else(|| {
          file_properties
            .and_then(|properties| properties.bit_depth())
            .filter(|&value| value > 0)
            .map(u32::from)
        }),
      codec: codec.map(|codec| codec.replace('_', " ").to_ascii_uppercase()),
      codec_profile: stream
        .and_then(|stream| stream.profile.as_deref())
        .and_then(known_text)
        .map(str::to_owned),
      compression,
      bitrate_mode,
      channel_layout: stream
        .and_then(|stream| stream.channel_layout.as_deref())
        .and_then(known_text)
        .map(str::to_owned),
      encoder: stream
        .and_then(|stream| tag_value(&stream.tags, "encoder"))
        .and_then(encoder_name)
        .or_else(|| file_properties.and(file_encoder))
        .map(str::to_owned),
    }
  };
  let audio_streams = if audio.is_empty() {
    vec![describe_stream(None)]
  } else {
    audio.iter().map(|&stream| describe_stream(Some(stream))).collect()
  };
  let native_chapters = super::chapters::read(path).ok().flatten();
  let chapters = match native_chapters {
    Some(chapters) if !chapters.is_empty() => Some(chapters),
    fallback => probe
      .as_ref()
      .map(|probe| {
        let mut chapters: Vec<_> = probe
          .chapters
          .iter()
          .filter_map(|chapter| {
            Some(TrackChapter {
              start_ms: seconds_to_ms(chapter.start_time.as_deref()?)?,
              title: tag_value(&chapter.tags, "title").unwrap_or_default().to_owned(),
            })
          })
          .collect();
        chapters.sort_by_key(|chapter| chapter.start_ms);
        chapters
      })
      .or(fallback),
  };

  TrackFileInfo {
    extension: audio_extension(path),
    size_bytes: size_bytes.to_string(),
    duration_ms,
    container: container(kind, format).map(str::to_owned),
    embedded_cover: cover.map(|(_, picture)| cover_info(picture)),
    audio_streams,
    default_audio_stream_index,
    chapters,
  }
}

fn seconds_to_ms(value: &str) -> Option<u32> {
  let duration = Duration::try_from_secs_f64(value.parse().ok()?).ok()?;
  u32::try_from(duration.as_millis()).ok()
}

fn positive_number(value: &str) -> Option<u32> {
  value.parse().ok().filter(|&value| value > 0)
}

#[derive(Deserialize)]
struct ProbeOutput {
  #[serde(default)]
  streams: Vec<ProbeStream>,
  #[serde(default)]
  chapters: Vec<ProbeChapter>,
  format: Option<ProbeFormat>,
}

#[derive(Deserialize)]
struct ProbeStream {
  index: u32,
  #[serde(rename = "codec_type", default)]
  kind: String,
  #[serde(rename = "codec_name")]
  codec: Option<String>,
  profile: Option<String>,
  channel_layout: Option<String>,
  duration: Option<String>,
  bit_rate: Option<String>,
  sample_rate: Option<String>,
  channels: Option<u32>,
  bits_per_sample: Option<u32>,
  bits_per_raw_sample: Option<String>,
  #[serde(default)]
  disposition: ProbeDisposition,
  #[serde(default)]
  tags: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct ProbeChapter {
  start_time: Option<String>,
  #[serde(default)]
  tags: BTreeMap<String, String>,
}

#[derive(Default, Deserialize)]
struct ProbeDisposition {
  #[serde(rename = "default", default)]
  is_default: u8,
}

#[derive(Deserialize)]
struct ProbeFormat {
  #[serde(default)]
  tags: BTreeMap<String, String>,
}

fn probe_command(executable: &Path) -> Command {
  let mut process = command(executable);
  process
    .args(["-v", "error", "-protocol_whitelist", "file"])
    .stdin(Stdio::null());
  process
}

fn probe_file(executable: &Path, path: &Path) -> Option<ProbeOutput> {
  let output = probe_command(executable)
    .args([
      "-show_chapters",
      "-show_entries",
      concat!(
        "stream=index,codec_type,codec_name,profile,channel_layout,duration,bit_rate,sample_rate,channels,",
        "bits_per_sample,bits_per_raw_sample:stream_disposition=default:stream_tags=encoder:",
        "format_tags=encoder,major_brand:chapter=start_time:chapter_tags=title"
      ),
      "-of",
      "json",
      "-i",
    ])
    .arg(path)
    .output()
    .ok()?;
  if !output.status.success() {
    return None;
  }
  serde_json::from_slice(&output.stdout).ok()
}

fn native_codec(kind: FileType) -> Option<&'static str> {
  Some(match kind {
    FileType::Aac => "aac",
    FileType::Ape => "ape",
    FileType::Flac => "flac",
    FileType::Opus => "opus",
    FileType::Vorbis => "vorbis",
    FileType::Speex => "speex",
    FileType::WavPack => "wavpack",
    _ => return None,
  })
}

fn container(kind: FileType, format: Option<&ProbeFormat>) -> Option<&'static str> {
  Some(match kind {
    FileType::Aac => "ADTS",
    FileType::Aiff => "AIFF",
    FileType::Ape => "APE",
    FileType::Flac => "FLAC",
    FileType::Mpeg => "MPEG Audio",
    FileType::Mp4 => match format
      .and_then(|format| tag_value(&format.tags, "major_brand"))
      .map(str::trim)
    {
      Some("qt") => "QuickTime",
      Some(brand) if brand.starts_with("3gp") => "3GP",
      Some(brand) if brand.starts_with("3g2") => "3G2",
      Some(brand) if !brand.is_empty() => "MP4",
      _ => "MP4 / QuickTime",
    },
    FileType::Mpc => "Musepack",
    FileType::Opus | FileType::Vorbis | FileType::Speex => "Ogg",
    FileType::Wav => "WAV",
    FileType::WavPack => "WavPack",
    _ => return None,
  })
}

fn compression(codec: &str) -> Option<AudioCompression> {
  Some(match codec {
    "flac" | "alac" | "ape" | "tta" | "tak" => AudioCompression::Lossless,
    "aac" | "mp1" | "mp2" | "mp3" | "vorbis" | "opus" | "speex" | "mpc7" | "mpc8" | "ac3" | "eac3" | "pcm_alaw"
    | "pcm_mulaw" => AudioCompression::Lossy,
    codec
      if ["pcm_s", "pcm_u", "pcm_f"]
        .iter()
        .any(|prefix| codec.starts_with(prefix)) =>
    {
      AudioCompression::Uncompressed
    }
    _ => return None,
  })
}

fn tag_value<'a>(tags: &'a BTreeMap<String, String>, key: &str) -> Option<&'a str> {
  tags
    .iter()
    .find(|(name, _)| name.eq_ignore_ascii_case(key))
    .map(|(_, value)| value.as_str())
}

fn known_text(value: &str) -> Option<&str> {
  let value = value.trim();
  (!value.is_empty() && !value.eq_ignore_ascii_case("unknown") && value != "N/A").then_some(value)
}

fn encoder_name(value: &str) -> Option<&str> {
  known_text(value).filter(|value| !value.starts_with("Lavf"))
}

fn cover_info(picture: &Picture) -> EmbeddedCoverInfo {
  let reader = image::ImageReader::new(Cursor::new(picture.data()))
    .with_guessed_format()
    .ok();
  let format = reader
    .as_ref()
    .and_then(image::ImageReader::format)
    .map(|format| format.to_mime_type())
    .or_else(|| picture.mime_type().map(|mime| mime.as_str()))
    .and_then(|mime| mime.strip_prefix("image/"))
    .map(str::to_ascii_uppercase);
  EmbeddedCoverInfo {
    format,
    dimensions: reader.and_then(|reader| reader.into_dimensions().ok()),
    size_bytes: picture.data().len().to_string(),
  }
}

/// MP3 frames at a fixed bitrate can differ by one padding byte.
fn mp3_bitrate_mode(executable: &Path, path: &Path, stream_index: u32) -> Option<AudioBitrateMode> {
  let mut child = probe_command(executable)
    .args([
      "-select_streams",
      &stream_index.to_string(),
      "-show_entries",
      "packet=size",
      "-of",
      "csv=p=0",
      "-i",
    ])
    .arg(path)
    .stdout(Stdio::piped())
    .stderr(Stdio::null())
    .spawn()
    .ok()?;
  let mut min = u32::MAX;
  let mut max = 0;
  let mut frames = 0;
  if let Some(stdout) = child.stdout.take() {
    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
      if let Some(size) = line.split(',').next().and_then(|size| size.trim().parse::<u32>().ok()) {
        min = min.min(size);
        max = max.max(size);
        frames += 1;
      }
    }
  }
  if !child.wait().ok()?.success() || frames < 2 {
    return None;
  }
  Some(if max - min <= 1 {
    AudioBitrateMode::Constant
  } else {
    AudioBitrateMode::Variable
  })
}
