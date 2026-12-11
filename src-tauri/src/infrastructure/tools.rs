//! The tools used for downloads and transcription, fetched on first use into the app data folder and run as child
//! processes without a console window.

use std::fs::{self, File};
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::{Mutex, PoisonError, RwLock, RwLockReadGuard};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::{Builder, NamedTempFile};

use crate::application::error::{AppError, AppResult};
use crate::application::ports::DownloadTools;
use crate::application::views::{Tool, ToolInstall, ToolInstallPhase, ToolVersions};
use crate::domain::download::DownloadError;

/// Where a tool comes from and which files of its archive are kept.
struct Release {
  tool: Tool,
  source: ReleaseSource,
  /// Names of the executables to keep; a direct download is saved under the first one.
  files: &'static [&'static str],
  zipped: bool,
  expected_bytes: Option<u64>,
}

enum ReleaseSource {
  GitHub { repository: &'static str, asset: &'static str, rolling: bool },
  Model(&'static str),
}

impl ReleaseSource {
  fn download_url(&self) -> String {
    match self {
      Self::GitHub { repository, asset, rolling } => {
        let route = if *rolling { "download/latest" } else { "latest/download" };
        format!("https://github.com/{repository}/releases/{route}/{asset}")
      }
      Self::Model(url) => (*url).into(),
    }
  }
}

#[derive(Deserialize)]
struct GitHubRelease {
  tag_name: String,
  assets: Vec<GitHubAsset>,
}

#[derive(Deserialize)]
struct GitHubAsset {
  id: u64,
  name: String,
  browser_download_url: String,
  size: u64,
  digest: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct InstalledRelease {
  asset: u64,
  directory: String,
}

#[cfg(windows)]
const RELEASES: &[Release] = &[
  Release {
    tool: Tool::YtDlp,
    source: ReleaseSource::GitHub { repository: "yt-dlp/yt-dlp", asset: "yt-dlp.exe", rolling: false },
    files: &["yt-dlp.exe"],
    zipped: false,
    expected_bytes: None,
  },
  Release {
    tool: Tool::Ffmpeg,
    source: ReleaseSource::GitHub {
      repository: "yt-dlp/FFmpeg-Builds",
      asset: "ffmpeg-master-latest-win64-gpl.zip",
      rolling: true,
    },
    files: &["ffmpeg.exe", "ffprobe.exe"],
    zipped: true,
    expected_bytes: None,
  },
  Release {
    tool: Tool::Deno,
    source: ReleaseSource::GitHub {
      repository: "denoland/deno",
      asset: "deno-x86_64-pc-windows-msvc.zip",
      rolling: false,
    },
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
      source: ReleaseSource::Model(concat!($base, $file)),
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
const RELEASE_DIRECTORY_PREFIX: &str = "release-";

/// The tools folder and the versions found there, cached until a tool changes.
pub struct ToolKit {
  dir: PathBuf,
  versions: Mutex<Option<ToolVersions>>,
  yt_dlp_use: RwLock<()>,
  ffmpeg_use: RwLock<()>,
  deno_use: RwLock<()>,
}

impl ToolKit {
  pub fn new(dir: PathBuf) -> Self {
    Self {
      dir,
      versions: Mutex::new(None),
      yt_dlp_use: RwLock::new(()),
      ffmpeg_use: RwLock::new(()),
      deno_use: RwLock::new(()),
    }
  }

  pub fn yt_dlp(&self) -> PathBuf {
    self.download_tool_dir(Tool::YtDlp).join(exe("yt-dlp"))
  }

  pub fn deno(&self) -> PathBuf {
    self.download_tool_dir(Tool::Deno).join(exe("deno"))
  }

  pub fn ffmpeg(&self) -> PathBuf {
    self.ffmpeg_dir().join(exe("ffmpeg"))
  }

  pub fn ffprobe(&self) -> Option<PathBuf> {
    let name = exe("ffprobe");
    let managed = self.ffmpeg_dir().join(&name);
    if managed.is_file() {
      return Some(managed);
    }
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
      .filter(|dir| dir.is_absolute())
      .map(|dir| dir.join(&name))
      .find(|path| path.is_file())
  }

  pub fn ffmpeg_dir(&self) -> PathBuf {
    self.download_tool_dir(Tool::Ffmpeg)
  }

  pub fn use_media_tools(&self) -> [RwLockReadGuard<'_, ()>; 3] {
    [
      self.yt_dlp_use.read().unwrap_or_else(PoisonError::into_inner),
      self.use_ffmpeg(),
      self.deno_use.read().unwrap_or_else(PoisonError::into_inner),
    ]
  }

  pub fn use_ffmpeg(&self) -> RwLockReadGuard<'_, ()> {
    self.ffmpeg_use.read().unwrap_or_else(PoisonError::into_inner)
  }

  pub fn qwen_dir(&self) -> PathBuf {
    self.dir.join("qwen")
  }

  fn release_root(&self, release: &Release) -> PathBuf {
    self.dir.join("updates").join(release.files[0].trim_end_matches(".exe"))
  }

  fn installed_release(&self, release: &Release) -> Option<(InstalledRelease, PathBuf)> {
    let root = self.release_root(release);
    let current: InstalledRelease = serde_json::from_slice(&fs::read(root.join("current.json")).ok()?).ok()?;
    let suffix = current.directory.strip_prefix(RELEASE_DIRECTORY_PREFIX)?;
    if suffix.is_empty() || !suffix.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
      return None;
    }
    let dir = root.join(&current.directory);
    installed(&dir, release).then_some((current, dir))
  }

  fn download_tool_dir(&self, tool: Tool) -> PathBuf {
    RELEASES
      .iter()
      .find(|release| release.tool == tool)
      .and_then(|release| self.installed_release(release))
      .map_or_else(|| self.dir.clone(), |(_, dir)| dir)
  }

  fn read_versions(&self) -> ToolVersions {
    ToolVersions {
      yt_dlp: executable_version(&self.download_tool_dir(Tool::YtDlp), Tool::YtDlp),
      ffmpeg: executable_version(&self.ffmpeg_dir(), Tool::Ffmpeg),
      deno: executable_version(&self.download_tool_dir(Tool::Deno), Tool::Deno),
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
    let result = self.fetch_and_install(dir, &download, release, None, cancelled, progress);
    let _ = fs::remove_file(&download);
    result
  }

  fn fetch_and_install(
    &self,
    dir: &Path,
    download: &Path,
    release: &Release,
    asset: Option<&GitHubAsset>,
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
    let url = asset.map_or_else(|| release.source.download_url(), |asset| asset.browser_download_url.clone());
    let response = release_http().get(&url).call().map_err(fetch_error)?;
    let expected_bytes = asset.map(|asset| asset.size).or(release.expected_bytes);
    let total_bytes = asset.map(|asset| asset.size).or_else(|| {
      response.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok())
    });
    {
      let mut reader = response.into_body().into_reader();
      let mut writer = BufWriter::new(File::create(download).map_err(fetch_error)?);
      let mut buffer = vec![0u8; 64 * 1024];
      let (mut done_bytes, mut reported) = (0u64, 0u64);
      let mut digest = asset.map(|_| Sha256::new());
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
        done_bytes += read as u64;
        if asset.is_some_and(|asset| done_bytes > asset.size) {
          return Err(fetch_error("The download exceeds its expected size"));
        }
        writer.write_all(&buffer[..read]).map_err(fetch_error)?;
        if let Some(digest) = &mut digest {
          digest.update(&buffer[..read]);
        }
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
      if expected_bytes.is_some_and(|expected| done_bytes != expected) {
        let message = if asset.is_some() {
          "The download is incomplete"
        } else {
          "The Qwen model download is incomplete"
        };
        return Err(fetch_error(message));
      }
      if let Some((asset, digest)) = asset.zip(digest) {
        let actual = format!("sha256:{:x}", digest.finalize());
        if asset.digest.as_deref() != Some(actual.as_str()) {
          return Err(fetch_error("The download checksum does not match the published release"));
        }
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

  fn update_release(
    &self,
    release: &Release,
    cancelled: &AtomicBool,
    progress: &mut dyn FnMut(ToolInstall),
  ) -> AppResult<()> {
    let ReleaseSource::GitHub { repository, asset, rolling } = &release.source else {
      return Err(DownloadError::UnsupportedPlatform.into());
    };
    check_cancelled(cancelled)?;
    let route = if *rolling { "tags/latest" } else { "latest" };
    let endpoint = format!("https://api.github.com/repos/{repository}/releases/{route}");
    let response = release_http()
      .get(&endpoint)
      .header("Accept", "application/vnd.github+json")
      .call()
      .map_err(fetch_error)?;
    let remote: GitHubRelease = serde_json::from_reader(response.into_body().into_reader()).map_err(fetch_error)?;
    let asset = remote
      .assets
      .into_iter()
      .find(|candidate| candidate.name == *asset)
      .ok_or_else(|| fetch_error(format!("The release has no {asset} download")))?;
    let current = self.installed_release(release);
    if current.as_ref().is_some_and(|(installed, _)| installed.asset == asset.id) {
      return Ok(());
    }

    let target_version = if *rolling {
      None
    } else {
      let target = release_version(&remote.tag_name).ok_or_else(|| fetch_error("Unexpected release version"))?;
      if executable_version(&self.download_tool_dir(release.tool), release.tool)
        .and_then(|version| release_version(&version))
        .is_some_and(|version| version >= target)
      {
        return Ok(());
      }
      Some(target)
    };
    if asset.digest.as_deref().is_none_or(|digest| !digest.starts_with("sha256:")) {
      return Err(fetch_error("The release has no SHA-256 checksum"));
    }
    let root = self.release_root(release);
    fs::create_dir_all(&root).map_err(fetch_error)?;
    let staging = Builder::new().prefix(RELEASE_DIRECTORY_PREFIX).tempdir_in(&root).map_err(fetch_error)?;
    let download = staging.path().join("asset.download");
    self.fetch_and_install(staging.path(), &download, release, Some(&asset), cancelled, progress)?;
    if release.zipped {
      fs::remove_file(download).map_err(fetch_error)?;
    }
    let version = executable_version(staging.path(), release.tool);
    if !installed(staging.path(), release)
      || version.is_none()
      || target_version.is_some_and(|target| version.as_deref().and_then(release_version) != Some(target))
    {
      return Err(fetch_error("The downloaded tool did not report the expected version"));
    }

    let directory = staging
      .path()
      .file_name()
      .and_then(|name| name.to_str())
      .ok_or_else(|| fetch_error("The tool staging directory has an invalid name"))?;
    let mut marker = NamedTempFile::new_in(&root).map_err(fetch_error)?;
    serde_json::to_writer(&mut marker, &InstalledRelease { asset: asset.id, directory: directory.into() })
      .map_err(fetch_error)?;
    marker.as_file().sync_all().map_err(fetch_error)?;
    check_cancelled(cancelled)?;
    let usage = match release.tool {
      Tool::YtDlp => &self.yt_dlp_use,
      Tool::Ffmpeg => &self.ffmpeg_use,
      Tool::Deno => &self.deno_use,
      _ => return Err(DownloadError::UnsupportedPlatform.into()),
    };
    let _idle = usage.write().unwrap_or_else(PoisonError::into_inner);
    check_cancelled(cancelled)?;
    {
      // Switch the whole release together, including both FFmpeg executables.
      let mut versions = self.versions.lock().unwrap_or_else(PoisonError::into_inner);
      marker.persist(root.join("current.json")).map_err(fetch_error)?;
      staging.keep();
      *versions = None;
    }
    if let Some((_, previous)) = current {
      let _ = fs::remove_dir_all(previous);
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
      if !installed(&self.download_tool_dir(release.tool), release) {
        self.update_release(release, cancelled, progress)?;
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

  fn update(&self, tool: Tool, progress: &mut dyn FnMut(ToolInstall)) -> AppResult<()> {
    let release = RELEASES
      .iter()
      .find(|release| release.tool == tool)
      .ok_or(DownloadError::UnsupportedPlatform)?;
    self
      .update_release(release, &AtomicBool::new(false), progress)
      .map_err(|error| fetch_error(format!("{}: {error}", release.files[0])))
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
      && !installed(&self.ffmpeg_dir(), release)
    {
      self.update_release(release, cancelled, progress)?;
    }

    Ok(())
  }
}

fn release_http() -> ureq::Agent {
  let timeout = Some(Duration::from_secs(30));
  ureq::Agent::config_builder()
    .user_agent("aio")
    .timeout_resolve(timeout)
    .timeout_connect(timeout)
    .timeout_recv_response(timeout)
    .timeout_per_read(timeout)
    .build()
    .into()
}

fn release_version(version: &str) -> Option<([u64; 3], bool)> {
  let version = version.strip_prefix('v').unwrap_or(version);
  let (numbers, stable) = version.split_once('-').map_or((version, true), |(numbers, _)| (numbers, false));
  let mut parts = numbers.split('.');
  let numbers = [parts.next()?.parse().ok()?, parts.next()?.parse().ok()?, parts.next()?.parse().ok()?];
  parts.next().is_none().then_some((numbers, stable))
}

fn executable_version(dir: &Path, tool: Tool) -> Option<String> {
  let (name, argument, field) = match tool {
    Tool::YtDlp => ("yt-dlp", "--version", None),
    Tool::Ffmpeg if dir.join(exe("ffprobe")).is_file() => ("ffmpeg", "-version", Some(2)),
    Tool::Deno => ("deno", "--version", Some(1)),
    _ => return None,
  };
  let output = command(&dir.join(exe(name))).arg(argument).output().ok()?;
  if !output.status.success() {
    return None;
  }
  let text = String::from_utf8_lossy(&output.stdout);
  let line = text.lines().next()?.trim();
  let version = field.map_or(line, |index| line.split_whitespace().nth(index).unwrap_or(line));
  (!version.is_empty()).then(|| version.to_owned())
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
