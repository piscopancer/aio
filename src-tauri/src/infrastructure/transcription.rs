use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use qwen3_aligner_wgpu::align_inference::Aligner;
use qwen3_aligner_wgpu::gpu::Backend as AlignerBackend;
use qwen3_aligner_wgpu::postprocess::AlignItem;
use qwen3_aligner_wgpu::words::is_kept_char;
use qwen3_asr_wgpu::{AsrInference, TranscribeOptions};

use super::tools::{QWEN_ALIGNER_DIR, QWEN_ASR_DIR, ToolKit, command, fetch_error, kill_tree, last_error};
use crate::application::error::{AppError, AppResult};
use crate::application::ports::LyricsTranscriber;
use crate::application::views::{TranscriptionMode, TranscriptionStage};

const WORKER_FLAG: &str = "--transcribe-worker";
const SAMPLE_RATE: usize = 16_000;
const CHUNK_SAMPLES: usize = 45 * SAMPLE_RATE;

impl LyricsTranscriber for ToolKit {
  fn transcribe(
    &self,
    path: &Path,
    mode: TranscriptionMode,
    cancelled: &AtomicBool,
    report: &mut dyn FnMut(TranscriptionStage),
  ) -> AppResult<String> {
    transcribe(self, path, mode, cancelled, report)
  }
}

/// Converts the track to PCM and decodes it locally. Only the draft lyrics leave the workspace.
fn transcribe(
  tools: &ToolKit,
  path: &Path,
  mode: TranscriptionMode,
  cancelled: &AtomicBool,
  mut report: impl FnMut(TranscriptionStage),
) -> AppResult<String> {
  let work = Workspace::new(&tools.qwen_dir())?;
  {
    let _ffmpeg = tools.use_ffmpeg();
    run(
      command(&tools.ffmpeg())
        .current_dir(&work.0)
        .args(["-nostdin", "-v", "error", "-protocol_whitelist", "file", "-i"])
        .arg(path)
        .args(["-map", "0:a:0", "-ac", "1", "-ar"])
        .arg(SAMPLE_RATE.to_string())
        .args(["-c:a", "pcm_s16le", "audio.wav"]),
      cancelled,
      |_| {},
    )?;
  }

  report(TranscriptionStage::Recognizing { percent: 0 });
  let executable = std::env::current_exe().map_err(fetch_error)?;
  let mode = match mode {
    TranscriptionMode::Plain => "plain",
    TranscriptionMode::Lines => "lines",
    TranscriptionMode::Words => "words",
  };
  run(
    command(&executable).current_dir(&work.0).args([WORKER_FLAG, mode]),
    cancelled,
    |line| {
      if let Some(percent) = line.strip_prefix("aio-progress=").and_then(|value| value.parse::<u8>().ok()) {
        report(TranscriptionStage::Recognizing { percent });
      }
    },
  )?;
  fs::read_to_string(work.0.join("lyrics.txt")).map_err(fetch_error)
}

struct Workspace(PathBuf);

impl Workspace {
  fn new(parent: &Path) -> AppResult<Self> {
    let path = parent.join(format!("transcription-{:016x}", rand::random::<u64>()));
    fs::create_dir(&path).map_err(fetch_error)?;
    Ok(Self(path))
  }
}

impl Drop for Workspace {
  fn drop(&mut self) {
    let _ = fs::remove_file(self.0.join("audio.wav"));
    let _ = fs::remove_file(self.0.join("lyrics.txt"));
    let _ = fs::remove_dir(&self.0);
  }
}

fn run(cmd: &mut Command, cancelled: &AtomicBool, mut on_line: impl FnMut(&str)) -> AppResult<()> {
  if cancelled.load(Ordering::Relaxed) {
    return Err(AppError::Fetch("Transcription cancelled".into()));
  }
  let mut child = cmd
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped())
    .spawn()
    .map_err(fetch_error)?;
  let stderr = child.stderr.take().expect("stderr is piped");
  let (send, receive) = mpsc::channel();
  let reader = thread::spawn(move || {
    for line in BufReader::new(stderr).split(b'\n').map_while(Result::ok) {
      if send.send(line).is_err() {
        break;
      }
    }
  });
  let mut error = Vec::new();
  let mut read = |line: Vec<u8>| {
    let line = String::from_utf8_lossy(&line);
    on_line(line.trim());
    if !line.trim().is_empty() {
      // The trailing diagnostics contain the error. Keep their size independent of the track length.
      if error.len() >= 8192 {
        error.clear();
      }
      error.extend_from_slice(line.as_bytes());
      error.push(b'\n');
    }
  };
  let status = loop {
    if cancelled.load(Ordering::Relaxed) {
      kill_tree(&mut child);
      let _ = child.wait();
      break Err(AppError::Fetch("Transcription cancelled".into()));
    }
    for line in receive.try_iter().take(64) {
      read(line);
    }
    match child.try_wait() {
      Ok(Some(status)) => break Ok(status),
      Ok(None) => thread::sleep(Duration::from_millis(75)),
      Err(error) => {
        kill_tree(&mut child);
        let _ = child.wait();
        break Err(fetch_error(error));
      }
    }
  };
  let _ = reader.join();
  for line in receive {
    read(line);
  }
  if status?.success() {
    Ok(())
  } else {
    Err(AppError::Fetch(last_error(&error)))
  }
}

/// Run inference in a child so cancellation terminates native CPU and GPU work immediately.
pub fn run_worker_if_requested() -> Option<AppResult<()>> {
  let mut args = std::env::args_os().skip(1);
  if args.next().as_deref()? != WORKER_FLAG {
    return None;
  }
  let mode = match args.next().as_ref().and_then(|mode| mode.to_str()) {
    Some("plain") => TranscriptionMode::Plain,
    Some("lines") => TranscriptionMode::Lines,
    Some("words") => TranscriptionMode::Words,
    _ => return Some(Err(fetch_error("Unknown transcription mode"))),
  };
  Some(run_worker(mode))
}

fn run_worker(mode: TranscriptionMode) -> AppResult<()> {
  let samples = hound::WavReader::open("audio.wav")
    .map_err(fetch_error)?
    .into_samples::<i16>()
    .map(|sample| sample.map(|sample| f32::from(sample) / 32_768.0))
    .collect::<Result<Vec<_>, _>>()
    .map_err(fetch_error)?;
  if samples.is_empty() {
    return fs::write("lyrics.txt", "").map_err(fetch_error);
  }

  let clips = samples.chunks(CHUNK_SAMPLES);
  let clip_count = clips.len();
  let plain = mode == TranscriptionMode::Plain;
  let recognition_end = if plain { 100 } else { 70 };
  let asr_dir = Path::new("..").join(QWEN_ASR_DIR);
  let asr = AsrInference::new(&asr_dir).map_err(fetch_error)?;
  let mut transcripts = Vec::with_capacity(clip_count);
  for (index, clip) in clips.clone().enumerate() {
    let result = asr.transcribe_samples(clip, TranscribeOptions::default()).map_err(fetch_error)?;
    transcripts.push(result);
    let percent = (index + 1) * recognition_end / clip_count;
    eprintln!("aio-progress={percent}");
  }
  drop(asr);

  let mut lines = Vec::new();
  if plain {
    lines.extend(transcripts.iter().map(|result| result.text.trim()).filter(|text| !text.is_empty()).map(str::to_owned));
  } else if transcripts.iter().any(|result| !result.text.trim().is_empty()) {
    let aligner_dir = Path::new("..").join(QWEN_ALIGNER_DIR);
    let mut aligner = Aligner::load_backend(AlignerBackend::Auto, &aligner_dir).map_err(fetch_error)?;
    for (index, (clip, result)) in clips.zip(transcripts).enumerate() {
      if !result.text.trim().is_empty() {
        let language = (!result.language.is_empty()).then_some(result.language.as_str());
        let (_, words) = aligner.align_samples(clip, &result.text, language).map_err(fetch_error)?;
        let offset_ms = (index * CHUNK_SAMPLES * 1_000 / SAMPLE_RATE) as i64;
        render_lines(&result.text, &words, language, offset_ms, mode, &mut lines)?;
      }
      let percent = recognition_end + (index + 1) * (100 - recognition_end) / clip_count;
      eprintln!("aio-progress={percent}");
    }
  }
  fs::write("lyrics.txt", lines.join("\n")).map_err(fetch_error)
}

fn word_spans(text: &str, words: &[AlignItem]) -> Option<Vec<usize>> {
  // The aligner drops punctuation. Map its units back to spans in the original text.
  let mut letters = text.char_indices().filter(|&(_, ch)| is_kept_char(ch)).peekable();
  let mut starts = Vec::with_capacity(words.len() + 1);
  for word in words {
    let &(start, _) = letters.peek()?;
    starts.push(start);
    for expected in word.text.chars() {
      if letters.next().is_none_or(|(_, actual)| actual != expected) {
        return None;
      }
    }
  }
  if letters.next().is_some() {
    return None;
  }
  starts[0] = 0;
  starts.push(text.len());
  Some(starts)
}

fn render_lines(
  text: &str,
  words: &[AlignItem],
  language: Option<&str>,
  offset_ms: i64,
  mode: TranscriptionMode,
  lines: &mut Vec<String>,
) -> AppResult<()> {
  if words.is_empty() {
    return Err(fetch_error("Qwen returned no word timestamps"));
  }
  // Language-specific tokenizers may normalize the text before alignment.
  let starts = word_spans(text, words);
  let join_with_spaces = !matches!(language, Some("Japanese" | "Chinese" | "Cantonese"));
  let mut body = String::new();
  let mut line_start = 0;
  let mut word_count = 0;
  for (index, word) in words.iter().enumerate() {
    let start = offset_ms + (word.start_time * 1_000.0).round() as i64;
    if word_count == 0 {
      line_start = start;
    } else if starts.is_none() && join_with_spaces {
      body.push(' ');
    }
    if mode == TranscriptionMode::Words {
      body.push_str(&format!("<{}>", timestamp(start)));
    }
    let span = starts.as_ref().map_or(word.text.as_str(), |starts| &text[starts[index]..starts[index + 1]]);
    body.push_str(span);
    word_count += 1;
    let end_of_phrase = span.trim_end().ends_with(['.', '!', '?', '。', '！', '？']);
    let ends_line = words.get(index + 1).is_none_or(|next| {
      end_of_phrase || span.contains('\n') || next.start_time - word.end_time >= 0.65 || word_count >= 12
    });
    if ends_line {
      lines.push(format!("[{}]{}", timestamp(line_start), body.trim()));
      body.clear();
      word_count = 0;
    }
  }
  Ok(())
}

fn timestamp(ms: i64) -> String {
  let ms = ms.max(0);
  format!("{:02}:{:02}.{:03}", ms / 60_000, (ms / 1000) % 60, ms % 1000)
}
