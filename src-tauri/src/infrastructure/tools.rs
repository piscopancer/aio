//! The tools used for downloads and transcription, fetched on first use into the app data folder and run as child
//! processes without a console window.

use std::fs::{self, File};
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use crate::application::error::{AppError, AppResult};
use crate::application::ports::DownloadTools;
use crate::application::views::{Tool, ToolInstall, ToolInstallPhase, ToolVersions};
use crate::domain::download::DownloadError;

/// Where a tool comes from and which files of its archive are kept.
struct Release {
  tool: Tool,
  url: &'static str,
  /// Names of the executables to keep; a direct download is saved under the first one.
  files: &'static [&'static str],
  zipped: bool,
  expected_bytes: Option<u64>,
}

#[cfg(windows)]
const RELEASES: &[Release] = &[
  Release {
    tool: Tool::YtDlp,
    url: "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe",
    files: &["yt-dlp.exe"],
    zipped: false,
    expected_bytes: None,
  },
  Release {
    tool: Tool::Ffmpeg,
    url: "https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
    files: &["ffmpeg.exe", "ffprobe.exe"],
    zipped: true,
    expected_bytes: None,
  },
  Release {
    tool: Tool::Deno,
    url: "https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip",
    files: &["deno.exe"],
    zipped: true,
    expected_bytes: None,
  },
];

#[cfg(not(windows))]
const RELEASES: &[Release] = &[];

const QWEN_VERSION: &str = "1.7B";
const QWEN_ALIGNER_VERSION: &str = "0.6B";
pub const QWEN_ASR_DIR: &str = "asr";
pub const QWEN_ALIGNER_DIR: &str = "aligner";

macro_rules! model_releases {
  ($tool:ident, $base:literal, $(($file:literal, $size:literal)),+ $(,)?) => {
    &[$(Release {
      tool: Tool::$tool,
      url: concat!($base, $file),
      files: &[$file],
      zipped: false,
      expected_bytes: Some($size),
    }),+]
  };
}

const QWEN_ASR_RELEASES: &[Release] = model_releases!(
  Qwen,
  "https://huggingface.co/Qwen/Qwen3-ASR-1.7B-hf/resolve/bcd2b5b7f32b480ab5790554cfa8347f246a14f3/",
  ("config.json", 2_399),
  ("tokenizer.json", 11_429_653),
  ("tokenizer_config.json", 998),
  ("chat_template.jinja", 1_434),
  ("model.safetensors", 4_076_193_080),
);
const QWEN_ALIGNER_RELEASES: &[Release] = model_releases!(
  QwenAligner,
  "https://huggingface.co/Qwen/Qwen3-ForcedAligner-0.6B-hf/resolve/c07281df297b9905d24a508279258cccf987a064/",
  ("config.json", 248_029),
  ("tokenizer.json", 11_429_842),
  ("tokenizer_config.json", 998),
  ("model.safetensors", 1_835_545_960),
);
/// Bytes between two progress reports while a tool downloads.
const REPORT_EVERY: u64 = 512 * 1024;

/// The tools folder and the versions found there, cached until a tool changes.
pub struct ToolKit {
  dir: PathBuf,
  versions: Mutex<Option<ToolVersions>>,
}

impl ToolKit {
  pub fn new(dir: PathBuf) -> Self {
    Self {
      dir,
      versions: Mutex::new(None),
    }
  }

  pub fn yt_dlp(&self) -> PathBuf {
    self.dir.join(exe("yt-dlp"))
  }

  pub fn deno(&self) -> PathBuf {
    self.dir.join(exe("deno"))
  }

  pub fn ffmpeg(&self) -> PathBuf {
    self.dir.join(exe("ffmpeg"))
  }

  pub fn qwen_dir(&self) -> PathBuf {
    self.dir.join("qwen")
  }

  /// ffmpeg and ffprobe live side by side in the tools folder, which is what yt-dlp is pointed at.
  pub fn dir(&self) -> &Path {
    &self.dir
  }

  fn path(&self, tool: Tool) -> PathBuf {
    match tool {
      Tool::YtDlp => self.yt_dlp(),
      Tool::Ffmpeg => self.ffmpeg(),
      Tool::Deno => self.deno(),
      Tool::Qwen => self.qwen_dir(),
      Tool::QwenAligner => self.qwen_dir(),
    }
  }

  fn read_versions(&self) -> ToolVersions {
    let first_line = |tool: Tool, arg: &str| {
      let path = self.path(tool);
      if !path.exists() {
        return None;
      }
      let output = command(&path).arg(arg).output().ok()?;
      let text = String::from_utf8_lossy(&output.stdout);
      text.lines().next().map(|line| line.trim().to_owned())
    };
    ToolVersions {
      yt_dlp: first_line(Tool::YtDlp, "--version"),
      // "ffmpeg version N-12345-g1234 Copyright ..." becomes "N-12345-g1234"
      ffmpeg: self
        .dir
        .join(exe("ffprobe"))
        .is_file()
        .then(|| first_line(Tool::Ffmpeg, "-version"))
        .flatten()
        .map(|line| line.split_whitespace().nth(2).unwrap_or(&line).to_owned()),
      // "deno 2.5.0 (stable, release, x86_64-pc-windows-msvc)" becomes "2.5.0"
      deno: first_line(Tool::Deno, "--version").map(|line| line.split_whitespace().nth(1).unwrap_or(&line).to_owned()),
      qwen: (cfg!(feature = "transcription")
        && QWEN_ASR_RELEASES.iter().all(|release| installed(&self.qwen_dir().join(QWEN_ASR_DIR), release)))
      .then(|| QWEN_VERSION.to_owned()),
      qwen_aligner: (cfg!(feature = "transcription")
        && QWEN_ALIGNER_RELEASES.iter().all(|release| installed(&self.qwen_dir().join(QWEN_ALIGNER_DIR), release)))
      .then(|| QWEN_ALIGNER_VERSION.to_owned()),
    }
  }

  fn forget_versions(&self) {
    *self.versions.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = None;
  }

  fn install_model(
    &self,
    dir: &Path,
    releases: &[Release],
    cancelled: &AtomicBool,
    progress: &mut dyn FnMut(ToolInstall),
  ) -> AppResult<()> {
    let total_bytes = releases.iter().filter_map(|release| release.expected_bytes).sum::<u64>();
    let mut done_bytes = 0;
    for release in releases {
      check_cancelled(cancelled)?;
      let size = release.expected_bytes.unwrap_or_default();
      if !installed(dir, release) {
        self.install(dir, release, cancelled, &mut |install| {
          let current_bytes = done_bytes + install.done_bytes.min(size);
          progress(ToolInstall {
            tool: install.tool,
            phase: if current_bytes == total_bytes { install.phase } else { ToolInstallPhase::Downloading },
            done_bytes: current_bytes,
            total_bytes: Some(total_bytes),
          });
        })?;
        self.forget_versions();
      }
      done_bytes += size;
    }
    Ok(())
  }

  fn install(
    &self,
    dir: &Path,
    release: &Release,
    cancelled: &AtomicBool,
    progress: &mut dyn FnMut(ToolInstall),
  ) -> AppResult<()> {
    fs::create_dir_all(dir).map_err(fetch_error)?;
    let download = dir.join(format!("{}.download", release.files[0]));
    let result = self.fetch_and_install(dir, &download, release, cancelled, progress);
    let _ = fs::remove_file(&download);
    result
  }

  fn fetch_and_install(
    &self,
    dir: &Path,
    download: &Path,
    release: &Release,
    cancelled: &AtomicBool,
    progress: &mut dyn FnMut(ToolInstall),
  ) -> AppResult<()> {
    check_cancelled(cancelled)?;
    progress(ToolInstall {
      tool: release.tool,
      phase: ToolInstallPhase::Downloading,
      done_bytes: 0,
      total_bytes: None,
    });
    let timeout = Some(Duration::from_secs(30));
    let http: ureq::Agent = ureq::Agent::config_builder()
      .timeout_resolve(timeout)
      .timeout_connect(timeout)
      .timeout_recv_response(timeout)
      .timeout_per_read(timeout)
      .build()
      .into();
    let response = http.get(release.url).call().map_err(fetch_error)?;
    let total_bytes = response
      .headers()
      .get("content-length")
      .and_then(|v| v.to_str().ok())
      .and_then(|v| v.parse::<u64>().ok());
    {
      let mut reader = response.into_body().into_reader();
      let mut writer = BufWriter::new(File::create(download).map_err(fetch_error)?);
      let mut buffer = vec![0u8; 64 * 1024];
      let (mut done_bytes, mut reported) = (0u64, 0u64);
      progress(ToolInstall {
        tool: release.tool,
        phase: ToolInstallPhase::Downloading,
        done_bytes,
        total_bytes,
      });
      loop {
        check_cancelled(cancelled)?;
        let read = reader.read(&mut buffer).map_err(fetch_error)?;
        if read == 0 {
          break;
        }
        writer.write_all(&buffer[..read]).map_err(fetch_error)?;
        done_bytes += read as u64;
        if done_bytes - reported >= REPORT_EVERY {
          reported = done_bytes;
          progress(ToolInstall {
            tool: release.tool,
            phase: ToolInstallPhase::Downloading,
            done_bytes,
            total_bytes,
          });
        }
      }
      writer.flush().map_err(fetch_error)?;
      check_cancelled(cancelled)?;
      if release.expected_bytes.is_some_and(|expected| done_bytes != expected) {
        return Err(AppError::Fetch("The Qwen model download is incomplete".into()));
      }
      progress(ToolInstall {
        tool: release.tool,
        phase: ToolInstallPhase::Installing,
        done_bytes,
        total_bytes,
      });
    }
    if release.zipped {
      self.unzip(dir, download, release.files, cancelled)
    } else {
      fs::rename(download, dir.join(release.files[0])).map_err(fetch_error)
    }
  }

  /// Takes the wanted executables out of an archive, wherever they sit inside it.
  fn unzip(&self, dir: &Path, archive: &Path, wanted: &[&str], cancelled: &AtomicBool) -> AppResult<()> {
    let mut zip = zip::ZipArchive::new(File::open(archive).map_err(fetch_error)?).map_err(fetch_error)?;
    let mut found = Vec::new();
    for index in 0..zip.len() {
      check_cancelled(cancelled)?;
      let mut entry = zip.by_index(index).map_err(fetch_error)?;
      let Some(name) = entry
        .enclosed_name()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
      else {
        continue;
      };
      if entry.is_file() && wanted.contains(&name.as_str()) && !found.contains(&name) {
        let target = dir.join(&name);
        let temporary = dir.join(format!("{name}.unpack"));
        let result = (|| {
          let mut out = File::create(&temporary)?;
          io::copy(&mut entry, &mut out)?;
          drop(out);
          fs::rename(&temporary, target)
        })();
        if let Err(error) = result {
          let _ = fs::remove_file(temporary);
          return Err(fetch_error(error));
        }
        found.push(name);
      }
    }
    if found.len() < wanted.len() {
      return Err(AppError::Fetch(format!(
        "{} lacks {}",
        archive.display(),
        wanted.join(", ")
      )));
    }
    Ok(())
  }
}

impl DownloadTools for ToolKit {
  fn versions(&self) -> ToolVersions {
    let mut cached = self.versions.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    cached.get_or_insert_with(|| self.read_versions()).clone()
  }

  fn install_missing(&self, cancelled: &AtomicBool, progress: &mut dyn FnMut(ToolInstall)) -> AppResult<()> {
    if RELEASES.is_empty() {
      return Err(DownloadError::UnsupportedPlatform.into());
    }
    for release in RELEASES {
      check_cancelled(cancelled)?;
      if !installed(&self.dir, release) {
        self.install(&self.dir, release, cancelled, progress)?;
        self.forget_versions();
      }
    }
    self.forget_versions();
    Ok(())
  }

  fn install_transcription(
    &self,
    tool: Tool,
    cancelled: &AtomicBool,
    progress: &mut dyn FnMut(ToolInstall),
  ) -> AppResult<()> {
    let (model_dir, releases) = match tool {
      Tool::Qwen => (QWEN_ASR_DIR, QWEN_ASR_RELEASES),
      Tool::QwenAligner => (QWEN_ALIGNER_DIR, QWEN_ALIGNER_RELEASES),
      Tool::Ffmpeg => return self.install_transcription_ffmpeg(cancelled, progress),
      _ => return Err(DownloadError::UnsupportedPlatform.into()),
    };
    self.install_model(&self.qwen_dir().join(model_dir), releases, cancelled, progress)
  }

  fn update(&self) -> AppResult<()> {
    let output = command(&self.yt_dlp()).arg("-U").output().map_err(fetch_error)?;
    self.forget_versions();
    if output.status.success() {
      Ok(())
    } else {
      Err(AppError::Fetch(last_error(&output.stderr)))
    }
  }
}

impl ToolKit {
  fn install_transcription_ffmpeg(
    &self,
    cancelled: &AtomicBool,
    progress: &mut dyn FnMut(ToolInstall),
  ) -> AppResult<()> {
    let ffmpeg = RELEASES.iter().find(|release| release.tool == Tool::Ffmpeg);
    if ffmpeg.is_none() && !self.ffmpeg().is_file() {
      return Err(DownloadError::UnsupportedPlatform.into());
    }
    if let Some(release) = ffmpeg
      && !installed(self.dir(), release)
    {
      self.install(self.dir(), release, cancelled, progress)?;
      self.forget_versions();
    }

    Ok(())
  }
}

fn check_cancelled(cancelled: &AtomicBool) -> AppResult<()> {
  if cancelled.load(Ordering::Relaxed) {
    return Err(DownloadError::ToolInstallationCancelled.into());
  }
  Ok(())
}

fn installed(dir: &Path, release: &Release) -> bool {
  release.files.iter().all(|file| {
    let Ok(meta) = fs::metadata(dir.join(file)) else {
      return false;
    };
    meta.is_file() && release.expected_bytes.map_or_else(|| meta.len() > 0, |bytes| meta.len() == bytes)
  })
}

/// A child process that opens no console window on Windows.
pub fn command(program: &Path) -> Command {
  #[allow(unused_mut)]
  let mut command = Command::new(program);
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt as _;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
  }
  command
}

/// Stops a tool together with the processes it started, such as the ffmpeg yt-dlp runs.
pub fn kill_tree(child: &mut Child) {
  #[cfg(windows)]
  {
    let pid = child.id().to_string();
    let _ = command(Path::new("taskkill")).args(["/T", "/F", "/PID", &pid]).status();
  }
  let _ = child.kill();
}

/// The most telling line a failed tool printed: its last "ERROR:" line, else its last line.
pub fn last_error(stderr: &[u8]) -> String {
  let text = String::from_utf8_lossy(stderr);
  let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
  lines
    .iter()
    .rev()
    .find_map(|line| line.strip_prefix("ERROR:"))
    .or(lines.last().copied())
    .unwrap_or("the tool failed without saying why")
    .trim()
    .to_owned()
}

pub fn fetch_error(error: impl std::fmt::Display) -> AppError {
  AppError::Fetch(error.to_string())
}

fn exe(name: &str) -> String {
  if cfg!(windows) {
    format!("{name}.exe")
  } else {
    name.to_owned()
  }
}
