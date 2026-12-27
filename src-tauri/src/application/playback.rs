use std::collections::{HashMap, HashSet};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use super::downloads::now;
use super::error::AppResult;
use super::ports::{
  AudioOutput, LibraryQueries, Notifier, PlayHistory, PlaybackSettings, PlayerSession, SavedSong, SettingsStore,
};
use super::views::{PlayerState, QueueItem, Track};
use crate::domain::ids::{PlayId, TrackId};
use crate::domain::playback::{
  Advance, Crossfade, Following, Listen, PlaybackContext, PlaybackError, Previous, Queue, QueueEntry, QueueKey,
  QueueSnapshot, Removal, RepeatMode, Volume, resume_point, seamless,
};

/// How often the player checks for the end of a track and reports the position.
const TICK: Duration = Duration::from_millis(250);

/// How often the position of a playing song is saved, so that a crash loses no more than this of it; the queue is
/// saved whenever it changes.
const SAVE_POSITION_EVERY: Duration = Duration::from_secs(5);

/// How long a song takes to fade in or out as it starts, stops, pauses or resumes, while fades are on.
pub const FADE_MS: u32 = 500;

pub enum PlayerCommand {
  Start {
    context: PlaybackContext,
    tracks: Vec<Track>,
    start: usize,
  },
  PlayImmediately(Track),
  Jump(QueueKey),
  Toggle,
  SetPreviewActive { active: bool, resume: bool, done: Sender<()> },
  Next,
  Previous,
  Seek(u32),
  /// Sets the level and lets the sound back in when it was muted.
  SetVolume(Volume),
  AdjustVolume(i8),
  /// Silences the player or lets it play at its level again, which stays as it was.
  SetMuted(bool),
  SetShuffle(bool),
  SetRepeat(RepeatMode),
  SetFades(bool),
  SetCrossfade(Crossfade),
  SetDiscordStatus(bool),
  Enqueue(Vec<Track>),
  Online(Vec<super::views::OnlineSong>, bool),
  Remove(QueueKey),
  /// Drops the queued songs the library no longer offers, such as those of a folder just hidden.
  Prune,
  /// Lets go of the playing file when it is one of `paths`, remembering where it was, so the file can be rewritten;
  /// `done` hears back once nothing holds it.
  Release {
    paths: Vec<String>,
    done: Sender<()>,
  },
  /// Swaps in the newer versions of queued tracks and picks a released file up again where it was.
  Refresh(Vec<Track>),
  ContextMerged { source: PlaybackContext, target: PlaybackContext },
}

/// Where a released track was, so it resumes there, going on with the same listen.
struct Suspended {
  position: Duration,
  playing: bool,
  listening: Option<Listening>,
}

/// The listen of the loaded song, with its id once the history keeps it and how much of it the history holds.
struct Listening {
  listen: Listen,
  id: Option<PlayId>,
  kept: Duration,
}

struct PlaybackRequest {
  command: PlayerCommand,
  published: Option<Sender<()>>,
}

/// Thread-safe handle the interface uses to drive the player and read its last published state.
pub struct PlayerHandle {
  commands: Sender<PlaybackRequest>,
  state: Arc<Mutex<PlayerState>>,
}

/// The receiving end of a `PlayerHandle`, consumed by the `PlaybackService` on the audio thread.
pub struct PlayerInbox {
  commands: Receiver<PlaybackRequest>,
  state: Arc<Mutex<PlayerState>>,
}

pub fn player_channel(settings: PlaybackSettings) -> (PlayerHandle, PlayerInbox) {
  let (sender, receiver) = mpsc::channel();
  let state = Arc::new(Mutex::new(PlayerState {
    context: None,
    queue: Vec::new(),
    index: None,
    is_playing: false,
    preview_active: false,
    stream_loading: false,
    position_ms: 0,
    volume: settings.volume.percent(),
    muted: false,
    shuffle: settings.shuffle,
    repeat: settings.repeat,
    fades: settings.fades,
    crossfade: settings.crossfade.seconds(),
    discord_status: settings.discord_status,
  }));
  (
    PlayerHandle {
      commands: sender,
      state: state.clone(),
    },
    PlayerInbox {
      commands: receiver,
      state,
    },
  )
}

impl PlayerHandle {
  pub fn send(&self, command: PlayerCommand) {
    // the player only stops when the app exits, so a failed send has nobody left to tell
    let _ = self.commands.send(PlaybackRequest { command, published: None });
  }

  pub fn state(&self) -> PlayerState {
    lock(&self.state).clone()
  }

  pub fn seek(&self, position_ms: u32) {
    let (published, wait) = mpsc::channel();
    let request = PlaybackRequest { command: PlayerCommand::Seek(position_ms), published: Some(published) };
    if self.commands.send(request).is_ok() {
      let _ = wait.recv();
    }
  }

  pub fn set_preview_active(&self, active: bool, resume: bool) -> bool {
    let (done, changed) = mpsc::channel();
    self.send(PlayerCommand::SetPreviewActive { active, resume, done });
    changed.recv().is_ok()
  }

  /// Runs `rewrite` on files while the player holds none of `paths`, then hands it the tracks as they are after.
  pub fn while_released<T>(&self, paths: Vec<String>, rewrite: impl FnOnce() -> (T, Vec<Track>)) -> T {
    let (done, released) = mpsc::channel();
    self.send(PlayerCommand::Release { paths, done });
    // a player that is gone holds nothing either
    let _ = released.recv();
    let (result, tracks) = rewrite();
    self.send(PlayerCommand::Refresh(tracks));
    result
  }

  /// Queues the tracks of a context and starts at `start`, or at the first track when it is not given; `order` lists the tracks in the order the view shows them when it is sorted, and the queue follows it.
  pub fn play(
    &self,
    queries: &dyn LibraryQueries,
    context: PlaybackContext,
    start: Option<TrackId>,
    order: Option<&[TrackId]>,
  ) -> AppResult<()> {
    let mut tracks = queries.context_tracks(&context)?;
    if let Some(order) = order {
      arrange(&mut tracks, order);
    }
    if tracks.is_empty() {
      return Err(PlaybackError::NothingToPlay.into());
    }
    let start = start
      .and_then(|id| tracks.iter().position(|track| track.id == id))
      .unwrap_or(0);
    self.send(PlayerCommand::Start { context, tracks, start });
    Ok(())
  }

  pub fn enqueue(&self, queries: &dyn LibraryQueries, ids: &[TrackId]) -> AppResult<()> {
    let tracks = queries.tracks_by_ids(ids)?;
    self.send(PlayerCommand::Enqueue(tracks));
    Ok(())
  }

  pub fn play_immediately(&self, queries: &dyn LibraryQueries, id: TrackId) -> AppResult<()> {
    let track = queries.tracks_by_ids(&[id])?.into_iter().next().ok_or(PlaybackError::NothingToPlay)?;
    self.send(PlayerCommand::PlayImmediately(track));
    Ok(())
  }
}

/// Runs the queue aggregate against an audio output; lives on the audio thread for the whole app lifetime.
pub struct PlaybackService<O: AudioOutput> {
  output: O,
  inbox: PlayerInbox,
  settings: Arc<dyn SettingsStore>,
  queries: Arc<dyn LibraryQueries>,
  history: Arc<dyn PlayHistory>,
  notifier: Arc<dyn Notifier>,
  queue: Queue<Track>,
  volume: Volume,
  /// The sound is off while the level stays, so unmuting goes back to it; it lasts for the session only.
  muted: bool,
  fades: bool,
  crossfade: Crossfade,
  discord_status: bool,
  loaded: bool,
  playing: bool,
  playing_before_preview: Option<bool>,
  preview_fade: Option<(Instant, Sender<()>)>,
  suspended: Option<Suspended>,
  listening: Option<Listening>,
  /// When the time the loaded song was heard for was last taken.
  heard_at: Instant,
  /// Where the current song resumes when it is first played, after the session was restored at startup.
  resume_at: Option<Duration>,
  /// The queue and position saved last, so that only what changed is written again.
  saved_queue: Option<QueueSnapshot<SavedSong>>,
  saved_position_ms: u32,
  saved_at: Instant,
}

impl<O: AudioOutput> PlaybackService<O> {
  pub fn new(
    output: O,
    inbox: PlayerInbox,
    settings: Arc<dyn SettingsStore>,
    queries: Arc<dyn LibraryQueries>,
    history: Arc<dyn PlayHistory>,
    notifier: Arc<dyn Notifier>,
  ) -> Self {
    let saved = settings.playback_settings();
    Self {
      output,
      inbox,
      settings,
      queries,
      history,
      notifier,
      queue: Queue::new(saved.shuffle, saved.repeat),
      volume: saved.volume,
      muted: false,
      fades: saved.fades,
      crossfade: saved.crossfade,
      discord_status: saved.discord_status,
      loaded: false,
      playing: false,
      playing_before_preview: None,
      preview_fade: None,
      suspended: None,
      listening: None,
      heard_at: Instant::now(),
      resume_at: None,
      saved_queue: None,
      saved_position_ms: 0,
      saved_at: Instant::now(),
    }
  }

  pub fn run(mut self) {
    self.restore();
    self.publish();
    loop {
      let timeout = self.preview_fade.as_ref().map_or(TICK, |(end, _)| {
        end.saturating_duration_since(Instant::now()).min(TICK)
      });
      let received = self.inbox.commands.recv_timeout(timeout);
      // the wait went by as the player was before the command changes it
      self.hear();
      match received {
        Ok(PlaybackRequest { command, published }) => {
          if let Err(error) = self.handle(command) {
            self.notifier.playback_failed(&error);
          }
          if self.playing_before_preview.is_some() && self.playing {
            // A manual start waits at its first sample until the preview has faded out.
            self.output.pause(Duration::ZERO);
          }
          self.publish();
          if let Some(done) = published {
            let _ = done.send(());
          }
          self.save_session();
        }
        Err(RecvTimeoutError::Timeout) => {}
        Err(RecvTimeoutError::Disconnected) => break,
      }
      if self.preview_fade.as_ref().is_some_and(|(end, _)| Instant::now() >= *end) {
        self.finish_preview_fade();
        self.publish();
        self.save_session();
      }
      if !self.playing || self.playing_before_preview.is_some() {
        continue;
      }
      let next = match self.queue.following() {
        Following::Entry(entry) => entry.item().online.as_ref().map(|online| online.song.video_url.as_str()),
        _ => None,
      };
      self.output.prepare_next(next);
      let was_loading = self.output.stream_loading();
      if let Err(error) = self.output.poll_stream() {
        self.stop(Duration::ZERO);
        self.notifier.playback_failed(&error);
        self.publish();
        self.save_session();
      } else if self.output.finished() {
        if let Err(error) = self.next(Advance::TrackEnded) {
          self.notifier.playback_failed(&error);
        }
        self.publish();
        self.save_session();
      } else if self.approach_end().unwrap_or_else(|error| {
        self.notifier.playback_failed(&error);
        true
      }) {
        self.publish();
        self.save_session();
      } else {
        if was_loading && !self.output.stream_loading() {
          self.publish();
        }
        if self.saved_at.elapsed() >= SAVE_POSITION_EVERY {
          self.save_session();
          self.keep_listen();
        }
        let position_ms = self.position_ms();
        lock(&self.inbox.state).position_ms = position_ms;
        self.notifier.playback_progress(position_ms);
      }
    }
  }

  fn handle(&mut self, command: PlayerCommand) -> AppResult<()> {
    match command {
      PlayerCommand::Start { context, tracks, start } => {
        self.queue.start(context, tracks, start, &mut rand::rng())?;
        self.load_current(true, self.fade())
      }
      PlayerCommand::PlayImmediately(track) => {
        if self.queue.current().is_none_or(|entry| entry.item().id != track.id) {
          self.queue.insert_current(track);
        }
        self.load_current(true, self.fade())
      }
      PlayerCommand::Jump(key) => {
        self.queue.jump(key)?;
        self.load_current(true, self.fade())
      }
      PlayerCommand::Toggle => {
        if !self.loaded {
          match self.resume_at.take() {
            Some(position) => {
              self.load_current(false, Duration::ZERO)?;
              self.seek(position)?;
              self.output.play(self.fade());
              self.playing = true;
            }
            None => self.load_current(true, self.fade())?,
          }
        } else if self.playing {
          self.output.pause(self.fade());
          self.playing = false;
        } else {
          self.output.play(self.fade());
          self.playing = true;
        }
        Ok(())
      }
      PlayerCommand::SetPreviewActive { active, resume, done } => {
        self.set_preview_active(active, resume, done);
        Ok(())
      }
      PlayerCommand::Next => self.next(Advance::Skipped),
      PlayerCommand::Previous => match self.queue.go_back(self.output.position()) {
        Previous::Restart if self.loaded => self.seek(Duration::ZERO),
        Previous::Restart => Ok(()),
        Previous::Go(_) => self.load_current(true, self.fade()),
      },
      PlayerCommand::Seek(position_ms) => {
        if !self.loaded {
          self.load_current(false, Duration::ZERO)?;
        }
        self.seek(Duration::from_millis(position_ms.into()))
      }
      PlayerCommand::SetVolume(volume) => self.set_volume(volume),
      PlayerCommand::AdjustVolume(step) => {
        let volume = self.volume.adjust(step);
        if volume == self.volume && !self.muted {
          return Ok(());
        }
        self.set_volume(volume)
      }
      PlayerCommand::SetMuted(muted) => {
        self.muted = muted;
        self.output.set_volume(self.audible());
        Ok(())
      }
      PlayerCommand::SetShuffle(shuffle) => {
        self.queue.set_shuffle(shuffle, &mut rand::rng());
        self.save_settings()
      }
      PlayerCommand::SetRepeat(repeat) => {
        self.queue.set_repeat(repeat);
        self.save_settings()
      }
      PlayerCommand::SetFades(fades) => {
        self.fades = fades;
        self.save_settings()
      }
      PlayerCommand::SetCrossfade(crossfade) => {
        self.crossfade = crossfade;
        self.save_settings()
      }
      PlayerCommand::SetDiscordStatus(shown) => {
        self.discord_status = shown;
        self.save_settings()
      }
      PlayerCommand::Online(songs, play) => {
        let tracks = songs.into_iter().map(|song| song.track()).collect();
        self.queue.insert_next(tracks, play);
        if play { self.load_current(true, self.fade()) } else { Ok(()) }
      }
      PlayerCommand::Enqueue(tracks) => {
        self.queue.enqueue(tracks);
        Ok(())
      }
      PlayerCommand::Remove(key) => match self.queue.remove(key)? {
        Removal::Other => Ok(()),
        Removal::Current { has_next: true } => self.load_current(self.playing, self.fade()),
        Removal::Current { has_next: false } => {
          self.stop(self.fade());
          Ok(())
        }
      },
      PlayerCommand::Prune => {
        let ids: Vec<TrackId> = self.queue.entries().iter()
          .filter(|entry| entry.item().online.is_none())
          .map(|entry| entry.item().id)
          .collect();
        let kept: HashSet<TrackId> = self
          .queries
          .tracks_by_ids(&ids)?
          .into_iter()
          .map(|track| track.id)
          .collect();
        let current = self.queue.current().map(QueueEntry::key);
        let mut gone: Vec<QueueKey> = self
          .queue
          .entries()
          .iter()
          .filter(|entry| entry.item().online.is_none() && !kept.contains(&entry.item().id))
          .map(QueueEntry::key)
          .collect();
        // the playing song goes last, so the player moves on once, to a song that stays
        gone.sort_by_key(|key| Some(*key) == current);
        for key in gone {
          self.handle(PlayerCommand::Remove(key))?;
        }
        Ok(())
      }
      PlayerCommand::Release { paths, done } => {
        let held = self.loaded
          && self
            .queue
            .current()
            .is_some_and(|entry| paths.contains(&entry.item().path));
        if held {
          self.suspended = Some(Suspended {
            position: self.output.position(),
            playing: self.playing,
            listening: self.listening.take(),
          });
          self.stop(Duration::ZERO);
        }
        // a song still fading out may be one of those files as well
        self.output.cut_leaving();
        let _ = done.send(());
        Ok(())
      }
      PlayerCommand::Refresh(tracks) => {
        self
          .queue
          .refresh(|item| tracks.iter().find(|track| track.id == item.id).cloned());
        let Some(suspended) = self.suspended.take() else {
          return Ok(());
        };
        let loaded = self.load_current(false, Duration::ZERO);
        // the same song picked up again, so the listen goes on
        self.listening = suspended.listening;
        loaded?;
        self.seek(suspended.position)?;
        if suspended.playing {
          self.output.play(Duration::ZERO);
          self.playing = true;
        }
        Ok(())
      }
      PlayerCommand::ContextMerged { source, target } => {
        self.queue.replace_context(&source, target);
        Ok(())
      }
    }
  }

  fn next(&mut self, reason: Advance) -> AppResult<()> {
    let ended = self.queue.current().and_then(|entry| entry.item().album_id);
    if !self.queue.advance(reason, &mut rand::rng()) {
      self.stop(self.fade());
      return Ok(());
    }
    let next = self.queue.current().and_then(|entry| entry.item().album_id);
    let fade = match reason {
      Advance::TrackEnded if seamless(ended, next) => Duration::ZERO,
      Advance::TrackEnded | Advance::Skipped => self.fade(),
    };
    self.load_current(true, fade)
  }

  /// Gets the playing song ready for its end: its last moment fades out unless the next one goes on from it without a seam, and once it is within the crossfade the next one starts over it. True when it did, so the queue moved on.
  fn approach_end(&mut self) -> AppResult<bool> {
    let Some(ending) = self.queue.current().map(|entry| entry.item()) else {
      return Ok(false);
    };
    let next = match self.queue.following() {
      Following::End => None,
      Following::Unknown => Some(None),
      Following::Entry(entry) if seamless(ending.album_id, entry.item().album_id) => {
        self.output.fade_tail(Duration::ZERO);
        return Ok(false);
      }
      Following::Entry(entry) => Some(Some(Duration::from_millis(entry.item().duration_ms.into()))),
    };
    if ending.duration_ms == 0 { return Ok(false); }
    let length = Duration::from_millis(ending.duration_ms.into());
    self.output.fade_tail(self.fade());
    let Some(next) = next else { return Ok(false) };
    let overlap = self.crossfade.overlap(length, next);
    let left = length.saturating_sub(self.output.position());
    if overlap.is_zero() || left > overlap {
      return Ok(false);
    }
    self.queue.advance(Advance::TrackEnded, &mut rand::rng());
    // the two cross over what is left of the ending song, so it falls silent just as it ends
    self.load_current(true, left)?;
    Ok(true)
  }

  /// How long a song fades as it starts, stops, pauses or resumes; zero while fades are off.
  fn fade(&self) -> Duration {
    if self.fades { Duration::from_millis(FADE_MS.into()) } else { Duration::ZERO }
  }

  fn load_current(&mut self, play: bool, fade: Duration) -> AppResult<()> {
    // another song, or the same one from wherever it is asked for, so the restored place no longer applies
    self.resume_at = None;
    self.loaded = false;
    self.playing = false;
    self.end_listen();
    let Some(track) = self.queue.current().map(|entry| entry.item().clone()) else {
      self.output.unload(fade);
      return Err(PlaybackError::NothingToPlay.into());
    };
    self.output.load(&track, self.audible(), play, fade)?;
    self.loaded = true;
    self.playing = play;
    if track.online.is_some() { return Ok(()); }
    let length = Duration::from_millis(track.duration_ms.into());
    self.listening = Some(Listening {
      listen: Listen::new(track.id, self.queue.context(), length, now()),
      id: None,
      kept: Duration::ZERO,
    });
    Ok(())
  }

  /// Credits the loaded song with the time since this was last called, when it was playing all that time, and lets the
  /// home page know once that makes it count as a play.
  fn hear(&mut self) {
    let span = self.heard_at.elapsed();
    self.heard_at = Instant::now();
    if !self.playing || self.playing_before_preview.is_some() {
      return;
    }
    if let Some(listening) = &mut self.listening
      && listening.listen.hear(span)
    {
      self.keep_listen();
      self.notifier.history_changed();
    }
  }

  /// Writes the listen of the loaded song to the history as heard so far, once any of it was heard; a failure is only
  /// logged, since playing goes on all the same.
  fn keep_listen(&mut self) {
    let Some(listening) = &mut self.listening else {
      return;
    };
    let heard = listening.listen.heard();
    if heard == listening.kept {
      return;
    }
    let kept = match listening.id {
      Some(id) => self.history.update_listen(id, &listening.listen),
      None => self
        .history
        .add_listen(&listening.listen)
        .map(|id| listening.id = Some(id)),
    };
    match kept {
      Ok(()) => listening.kept = heard,
      Err(error) => eprintln!("saving the play history failed: {error}"),
    }
  }

  /// Ends the listen of the song that was loaded, keeping it in the history.
  fn end_listen(&mut self) {
    self.keep_listen();
    if self
      .listening
      .take()
      .is_some_and(|listening| !listening.listen.heard().is_zero())
    {
      self.notifier.history_changed();
    }
  }

  fn seek(&mut self, position: Duration) -> AppResult<()> {
    self.output.seek(position)?;
    self.notifier.playback_progress(self.position_ms());
    Ok(())
  }

  fn stop(&mut self, fade: Duration) {
    self.output.unload(fade);
    self.loaded = false;
    self.playing = false;
    self.end_listen();
  }

  fn set_volume(&mut self, volume: Volume) -> AppResult<()> {
    self.volume = volume;
    self.muted = false;
    self.output.set_volume(self.audible());
    self.save_settings()
  }

  fn finish_preview_fade(&mut self) {
    if let Some((_, done)) = self.preview_fade.take() {
      self.output.set_volume(Volume::SILENT);
      self.output.cut_leaving();
      let _ = done.send(());
    }
  }

  fn set_preview_active(&mut self, active: bool, resume: bool, done: Sender<()>) {
    if active {
      if self.playing_before_preview.is_none() {
        let fade = if self.playing && self.audible() != Volume::SILENT { self.fade() } else { Duration::ZERO };
        self.playing_before_preview = Some(self.playing);
        self.output.pause(fade);
        self.playing = false;
        self.preview_fade = Some((Instant::now() + fade, done));
        if fade.is_zero() {
          self.finish_preview_fade();
        }
        return;
      }
    } else if let Some(was_playing) = self.playing_before_preview.take() {
      self.finish_preview_fade();
      self.output.set_volume(self.audible());
      if self.loaded && (self.playing || (resume && was_playing)) {
        self.output.play(self.fade());
        self.playing = true;
      }
    }
    let _ = done.send(());
  }

  /// The preview owns the audio output until the WebView pauses it and completes the handoff.
  fn audible(&self) -> Volume {
    if self.muted || (self.playing_before_preview.is_some() && self.preview_fade.is_none()) {
      Volume::SILENT
    } else {
      self.volume
    }
  }

  fn save_settings(&self) -> AppResult<()> {
    self.settings.save_playback_settings(PlaybackSettings {
      volume: self.volume,
      shuffle: self.queue.shuffle(),
      repeat: self.queue.repeat(),
      fades: self.fades,
      crossfade: self.crossfade,
      discord_status: self.discord_status,
    })
  }

  fn position_ms(&self) -> u32 {
    let position = if self.loaded {
      self.output.position()
    } else {
      self.resume_at.unwrap_or_default()
    };
    u32::try_from(position.as_millis()).unwrap_or(u32::MAX)
  }

  /// Takes up the session of the last run, paused, with the songs that left the library dropped from its queue; the
  /// current song resumes a little before where it stopped, or from its start when it is a different one.
  fn restore(&mut self) {
    let Some(session) = self.settings.player_session() else {
      return;
    };
    let mut ids: Vec<_> = session.queue.items.iter().filter_map(|item| match item {
      SavedSong::Library(id) => Some(*id),
      SavedSong::Online(_) => None,
    }).collect();
    ids.sort_unstable();
    ids.dedup();
    let tracks: HashMap<TrackId, Track> = match self.queries.tracks_by_ids(&ids) {
      Ok(tracks) => tracks.into_iter().map(|track| (track.id, track)).collect(),
      Err(error) => {
        eprintln!("restoring the player failed: {error}");
        return;
      }
    };
    let (queue, current_kept) = session.queue.resolve(|item| match item {
      SavedSong::Library(id) => tracks.get(&id).cloned(),
      SavedSong::Online(song) => Some(song.track()),
    });
    self.queue.restore(queue);
    if self.queue.current().is_some() {
      let stopped = Duration::from_millis(session.position_ms.into());
      self.resume_at = Some(if current_kept {
        resume_point(stopped)
      } else {
        Duration::ZERO
      });
    }
  }

  /// Saves the queue when it changed, or else the position when it moved; a failure is only logged, since playing
  /// goes on all the same.
  fn save_session(&mut self) {
    let queue = self.queue.snapshot(|track| track.online.clone().map_or(SavedSong::Library(track.id), SavedSong::Online));
    let position_ms = self.position_ms();
    let saved = if self.saved_queue.as_ref() != Some(&queue) {
      let session = PlayerSession { queue, position_ms };
      let saved = self.settings.save_player_session(&session);
      self.saved_queue = Some(session.queue);
      saved
    } else if position_ms != self.saved_position_ms {
      self.settings.save_player_position(position_ms)
    } else {
      return;
    };
    self.saved_position_ms = position_ms;
    self.saved_at = Instant::now();
    if let Err(error) = saved {
      eprintln!("saving the player session failed: {error}");
    }
  }

  fn publish(&self) {
    let state = PlayerState {
      context: self.queue.context(),
      queue: self.queue.entries().iter().map(queue_item).collect(),
      index: self.queue.current_index().and_then(|index| u32::try_from(index).ok()),
      is_playing: self.playing,
      preview_active: self.playing_before_preview.is_some(),
      stream_loading: self.playing && self.playing_before_preview.is_none() && self.output.stream_loading(),
      position_ms: self.position_ms(),
      volume: self.volume.percent(),
      muted: self.muted,
      shuffle: self.queue.shuffle(),
      repeat: self.queue.repeat(),
      fades: self.fades,
      crossfade: self.crossfade.seconds(),
      discord_status: self.discord_status,
    };
    self.notifier.player_changed(&state);
    *lock(&self.inbox.state) = state;
  }
}

fn queue_item(entry: &QueueEntry<Track>) -> QueueItem {
  QueueItem {
    key: entry.key(),
    track: entry.item().clone(),
  }
}

fn lock(state: &Mutex<PlayerState>) -> MutexGuard<'_, PlayerState> {
  // a poisoned lock only means a reader panicked; the snapshot itself is always whole
  state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Puts the tracks in the order of `order`; tracks it leaves out, as when the view is a moment behind the library, keep their own order after the rest.
fn arrange(tracks: &mut [Track], order: &[TrackId]) {
  let rank: HashMap<TrackId, usize> = order.iter().enumerate().map(|(index, id)| (*id, index)).collect();
  tracks.sort_by_key(|track| rank.get(&track.id).copied().unwrap_or(usize::MAX));
}
