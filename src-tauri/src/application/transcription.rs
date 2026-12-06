use std::cmp::Reverse;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;

use super::downloads::DownloadService;
use super::error::{AppError, AppResult, Missing};
use super::ports::{LibraryQueries, LyricsTranscriber};
use super::views::{
  Tool, TranscriptionMode, TranscriptionStage, TranscriptionTask, TranscriptionTaskStage, TranscriptionView,
};
use crate::domain::download::DownloadError;
use crate::domain::ids::TrackId;

pub struct TranscriptionService {
  queries: Arc<dyn LibraryQueries>,
  transcriber: Arc<dyn LyricsTranscriber>,
  downloads: Arc<DownloadService>,
  jobs: Mutex<Jobs>,
}

#[derive(Default)]
struct Jobs {
  by_track: HashMap<TrackId, Arc<Job>>,
  next_order: u64,
}

struct Job {
  order: u64,
  mode: TranscriptionMode,
  stage: Mutex<TranscriptionStage>,
  cancelled: AtomicBool,
  dismissed: AtomicBool,
}

impl TranscriptionService {
  #[cfg(feature = "transcription")]
  pub fn new(
    queries: Arc<dyn LibraryQueries>,
    transcriber: Arc<dyn LyricsTranscriber>,
    downloads: Arc<DownloadService>,
  ) -> Self {
    Self {
      queries,
      transcriber,
      downloads,
      jobs: Mutex::new(Jobs::default()),
    }
  }

  pub fn start(self: &Arc<Self>, id: TrackId, mode: TranscriptionMode) {
    let job = {
      let mut jobs = lock(&self.jobs);
      if jobs.by_track.get(&id).is_some_and(|job| !lock(&job.stage).finished()) {
        return;
      }
      let job = Arc::new(Job {
        order: jobs.next_order,
        mode,
        stage: Mutex::new(TranscriptionStage::Installing { install: None }),
        cancelled: AtomicBool::new(false),
        dismissed: AtomicBool::new(false),
      });
      jobs.next_order += 1;
      jobs.by_track.insert(id, job.clone());
      job
    };

    let service = self.clone();
    let worker_job = job.clone();
    if let Err(error) = thread::Builder::new().spawn(move || {
      let result = service.run(id, mode, &worker_job);
      worker_job.finish(result);
    }) {
      job.finish(Err(AppError::Fetch(error.to_string())));
    }
  }

  pub fn view(&self, id: TrackId) -> Option<TranscriptionView> {
    let job = lock(&self.jobs).by_track.get(&id)?.clone();
    let mut stage = lock(&job.stage).clone();
    if matches!(stage, TranscriptionStage::Installing { .. }) {
      stage = TranscriptionStage::Installing {
        install: required_tools(job.mode).iter().find_map(|&tool| self.downloads.transcription_install(tool)),
      };
    }
    Some(TranscriptionView { mode: job.mode, stage })
  }

  pub fn tasks(&self) -> Vec<TranscriptionTask> {
    let mut tasks: Vec<_> = lock(&self.jobs)
      .by_track
      .iter()
      .filter_map(|(&track_id, job)| {
        if job.dismissed.load(Ordering::Acquire) {
          return None;
        }
        let stage = match &*lock(&job.stage) {
          TranscriptionStage::Installing { .. } => TranscriptionTaskStage::Installing,
          TranscriptionStage::Preparing => TranscriptionTaskStage::Preparing,
          TranscriptionStage::Recognizing { percent } => TranscriptionTaskStage::Recognizing { percent: *percent },
          TranscriptionStage::Cancelling => TranscriptionTaskStage::Cancelling,
          TranscriptionStage::Done { .. } => TranscriptionTaskStage::Done,
          TranscriptionStage::Failed { message } => TranscriptionTaskStage::Failed { message: message.clone() },
          TranscriptionStage::Cancelled => return None,
        };
        Some((job.order, TranscriptionTask { track_id, stage }))
      })
      .collect();
    tasks.sort_unstable_by_key(|(order, _)| Reverse(*order));
    tasks.into_iter().map(|(_, task)| task).collect()
  }

  pub fn dismiss(&self, id: TrackId) {
    if let Some(job) = lock(&self.jobs).by_track.get(&id)
      && lock(&job.stage).finished()
    {
      job.dismissed.store(true, Ordering::Release);
    }
  }

  pub fn cancel(&self, id: TrackId) {
    if let Some(job) = lock(&self.jobs).by_track.get(&id) {
      let mut stage = lock(&job.stage);
      if !stage.finished() {
        job.cancel(&mut stage);
      }
    }
  }

  pub fn cancel_transcription_download(&self, tool: Tool) {
    let jobs = lock(&self.jobs);
    self.downloads.cancel_transcription_install(tool, || {
      for job in jobs.by_track.values() {
        let mut stage = lock(&job.stage);
        if matches!(*stage, TranscriptionStage::Installing { .. }) && required_tools(job.mode).contains(&tool) {
          job.cancel(&mut stage);
        }
      }
    });
  }

  pub fn download_qwen(&self, tool: Tool) -> AppResult<()> {
    if !matches!(tool, Tool::Qwen | Tool::QwenAligner) {
      return Err(DownloadError::UnsupportedPlatform.into());
    }
    match self.downloads.prepare_transcription_tool(tool, &AtomicBool::new(false)) {
      Err(AppError::Download(DownloadError::ToolInstallationCancelled)) => Ok(()),
      result => result,
    }
  }

  fn run(&self, id: TrackId, mode: TranscriptionMode, job: &Job) -> AppResult<String> {
    let track = self
      .queries
      .tracks_by_ids(&[id])?
      .into_iter()
      .next()
      .ok_or(AppError::NotFound(Missing::Track(id)))?;
    let path = Path::new(&track.path);
    if !path.is_file() {
      return Err(AppError::NotFound(Missing::TrackFile(track.path)));
    }
    for &tool in required_tools(mode) {
      self.downloads.prepare_transcription_tool(tool, &job.cancelled)?;
    }
    if job.cancelled.load(Ordering::Acquire) {
      return Ok(String::new());
    }
    job.report(TranscriptionStage::Preparing);
    self
      .transcriber
      .transcribe(path, mode, &job.cancelled, &mut |stage| job.report(stage))
  }
}

fn required_tools(mode: TranscriptionMode) -> &'static [Tool] {
  match mode {
    TranscriptionMode::Plain => &[Tool::Ffmpeg, Tool::Qwen],
    TranscriptionMode::Lines | TranscriptionMode::Words => &[Tool::Ffmpeg, Tool::Qwen, Tool::QwenAligner],
  }
}

impl Job {
  fn cancel(&self, stage: &mut TranscriptionStage) {
    self.cancelled.store(true, Ordering::Release);
    *stage = TranscriptionStage::Cancelling;
  }

  fn report(&self, next: TranscriptionStage) {
    let mut stage = lock(&self.stage);
    if !self.cancelled.load(Ordering::Acquire) {
      *stage = next;
    }
  }

  fn finish(&self, result: AppResult<String>) {
    let mut stage = lock(&self.stage);
    *stage = if self.cancelled.load(Ordering::Acquire) {
      TranscriptionStage::Cancelled
    } else {
      match result {
        Ok(text) if !text.trim().is_empty() => TranscriptionStage::Done { text },
        Ok(_) => TranscriptionStage::Failed { message: "No lyrics were recognized.".into() },
        Err(error) => TranscriptionStage::Failed { message: error.to_string() },
      }
    };
  }
}

impl TranscriptionStage {
  fn finished(&self) -> bool {
    matches!(self, Self::Cancelled | Self::Done { .. } | Self::Failed { .. })
  }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|error| error.into_inner())
}
