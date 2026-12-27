use std::io::Read;
use std::path::Path;
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::Duration;

use rodio::source::SineWave;
use rodio::{DeviceSinkBuilder, MixerDeviceSink, Player, Source};

use crate::application::error::{AppError, AppResult};
use crate::application::ports::{AudioOutput, AudioPreview};
use crate::application::views::Track;
use crate::domain::playback::Volume;
use crate::infrastructure::fader::{self, Course, FadeControl};
use crate::infrastructure::opus;
use super::preview_audio::{PreviewAudioCache, StreamReader};
use crate::application::downloads::DownloadService;

type Sound = Box<dyn Source + Send>;

// A seekable MP4 decoder scans through the last fragment before returning the first sample.
struct StreamingMp4 {
  start: StreamReader,
  decoder: rodio::Decoder<StreamReader>,
}

impl StreamingMp4 {
  fn open(start: &StreamReader) -> Result<rodio::Decoder<StreamReader>, rodio::decoder::DecoderError> {
    rodio::Decoder::builder()
      .with_byte_len(start.len())
      .with_seekable(false)
      .with_data(start.clone())
      .build()
  }
}

impl Iterator for StreamingMp4 {
  type Item = rodio::Sample;

  fn next(&mut self) -> Option<Self::Item> {
    // Rodio delivers seeks between samples. Keep the source alive until it processes the request.
    if self.start.seeking() { return Some(0.0); }
    self.decoder.next().or_else(|| self.start.seeking().then_some(0.0))
  }
}

impl Source for StreamingMp4 {
  fn current_span_len(&self) -> Option<usize> { self.decoder.current_span_len() }
  fn channels(&self) -> rodio::ChannelCount { self.decoder.channels() }
  fn sample_rate(&self) -> rodio::SampleRate { self.decoder.sample_rate() }
  fn total_duration(&self) -> Option<Duration> { self.decoder.total_duration() }

  fn try_seek(&mut self, position: Duration) -> Result<(), rodio::source::SeekError> {
    self.start.resume_reading();
    // A forward-only decoder cannot rewind past its internal buffer. Reopen the same cached bytes.
    let mut decoder = Self::open(&self.start).map_err(|error| rodio::source::SeekError::Other(Arc::new(error)))?;
    decoder.try_seek(position)?;
    self.decoder = decoder;
    Ok(())
  }
}

fn decode_stream(reader: StreamReader) -> Result<(Sound, Option<StreamReader>), rodio::decoder::DecoderError> {
  let mut header = [0; 8];
  if reader.len() > 0 && !reader.complete() && reader.clone().read_exact(&mut header).is_ok()
    && &header[4..] == b"ftyp"
    && let Ok(decoder) = StreamingMp4::open(&reader)
  {
    return Ok((Box::new(StreamingMp4 { start: reader.clone(), decoder }), Some(reader)));
  }

  // MP4 files with trailing metadata need random access. The original cursor is still at zero.
  let builder = rodio::Decoder::builder();
  let builder = if reader.len() == 0 { builder.with_seekable(false) } else { builder.with_byte_len(reader.len()) };
  Ok((Box::new(builder.with_data(reader).build()?), None))
}

struct BufferedSong {
  seek_reader: Option<StreamReader>,
  cache: Arc<PreviewAudioCache>,
  token: String,
}

impl Drop for BufferedSong {
  fn drop(&mut self) { self.cache.pause(&self.token); }
}

struct Pending {
  url: String,
  ready: mpsc::Receiver<AppResult<(BufferedSong, Sound)>>,
  _active: Arc<()>,
}

struct Loading {
  pending: Pending,
  volume: Volume,
  fade: Duration,
  position: Duration,
  duration: Duration,
}

struct Streams {
  downloads: Arc<DownloadService>,
  cache: Arc<PreviewAudioCache>,
  current: Option<BufferedSong>,
  next: Option<Pending>,
  loading: Option<Loading>,
}

impl Streams {
  fn start(&self, url: String) -> Pending {
    let (send, ready) = mpsc::channel();
    let downloads = self.downloads.clone();
    let cache = self.cache.clone();
    let link = url.clone();
    let active = Arc::new(());
    let request = Arc::downgrade(&active);
    thread::spawn(move || {
      let open = || -> AppResult<(BufferedSong, Sound)> {
        let AudioPreview::Cached(token) = downloads.stream(&link)? else {
          return Err(AppError::Audio("Audio stream unavailable".into()));
        };
        let reader = cache.listen(&token).ok_or_else(|| AppError::Audio("Audio stream unavailable".into()))?;
        let mut song = BufferedSong { cache: cache.clone(), token, seek_reader: None };
        if request.upgrade().is_none() { return Err(AppError::Audio("Audio stream cancelled".into())); }
        let (sound, seek_reader) = match decode_stream(reader) {
          Ok(sound) => sound,
          Err(error) => {
            let token = song.token.clone();
            drop(song);
            cache.discard(&token);
            return Err(AppError::Audio(error.to_string()));
          }
        };
        song.seek_reader = seek_reader;
        Ok((song, sound))
      };
      let result = open().or_else(|error| if request.upgrade().is_some() { open() } else { Err(error) });
      let _ = send.send(result);
    });
    Pending { url, ready, _active: active }
  }
}

/// Path prefix of scenario tracks, which play a generated tone instead of a file.
pub const FIXTURE_PREFIX: &str = "fixture:";

/// Runs `run` on a dedicated audio thread with the default output device, which cannot leave that thread.
pub fn spawn(run: impl FnOnce(RodioOutput) + Send + 'static) {
  thread::Builder::new()
    .name("audio".into())
    .spawn(move || run(RodioOutput::open()))
    .expect("failed to spawn the audio thread");
}

/// One track on its own rodio `Player`, so dropping it silences that track alone.
struct Deck {
  player: Player,
  control: Arc<FadeControl>,
}

/// Default sound device through rodio; the loaded track plays on one deck while those it replaced fade out on theirs.
pub struct RodioOutput {
  streams: Option<Streams>,
  device: Option<MixerDeviceSink>,
  current: Option<Deck>,
  /// Tracks replaced or stopped that are still fading out; each ends on its own once silent.
  leaving: Vec<Deck>,
}

impl RodioOutput {
  pub fn connect_streams(&mut self, downloads: Arc<DownloadService>, cache: Arc<PreviewAudioCache>) {
    self.streams = Some(Streams { downloads, cache, current: None, next: None, loading: None });
  }

  fn open() -> Self {
    let device = DeviceSinkBuilder::open_default_sink()
      .inspect_err(|error| eprintln!("no audio output: {error}"))
      .ok()
      .map(|mut device| {
        device.log_on_drop(false);
        device
      });
    Self {
      streams: None,
      device,
      current: None,
      leaving: Vec::new(),
    }
  }

  /// Sends the loaded track off to fade out over `fade`, and lets go of those that have ended meanwhile.
  fn retire(&mut self, fade: Duration) {
    if let Some(streams) = &mut self.streams {
      streams.current = None;
      streams.loading = None;
    }
    self.leaving.retain(|deck| !deck.player.empty());
    if let Some(deck) = self.current.take()
      && !fade.is_zero()
    {
      deck.control.steer(Course::End, fade);
      self.leaving.push(deck);
    }
  }

  fn decks(&self) -> impl Iterator<Item = &Deck> {
    self.current.iter().chain(&self.leaving)
  }
}

impl RodioOutput {
  fn attach(&mut self, sound: Sound, duration: Duration, volume: Volume, play: bool, fade: Duration) -> AppResult<()> {
    let device = self
      .device
      .as_ref()
      .ok_or_else(|| AppError::Audio("no audio output device".into()))?;
    let course = if play { Course::Rise } else { Course::Hold };
    let (source, control) = fader::fade(sound, duration, course, fade);
    let player = Player::connect_new(device.mixer());
    player.set_volume(volume.gain());
    player.append(source);
    self.current = Some(Deck { player, control });
    Ok(())
  }
}

impl AudioOutput for RodioOutput {
  fn load(&mut self, track: &Track, volume: Volume, play: bool, fade: Duration) -> AppResult<()> {
    self.retire(fade);
    let duration = Duration::from_millis(track.duration_ms.into());
    if let Some(online) = &track.online {
      let streams = self.streams.as_mut().ok_or_else(|| AppError::Audio("Audio stream unavailable".into()))?;
      let url = &online.song.video_url;
      let pending = streams.next.take().filter(|next| &next.url == url).unwrap_or_else(|| streams.start(url.clone()));
      streams.loading = Some(Loading { pending, volume, fade, duration, position: Duration::ZERO });
      return Ok(());
    }
    self.attach(source(track)?, duration, volume, play, fade)
  }

  fn prepare_next(&mut self, url: Option<&str>) {
    let Some(streams) = &mut self.streams else { return };
    if streams.next.as_ref().map(|next| next.url.as_str()) != url {
      streams.next = url.map(|url| streams.start(url.to_owned()));
    }
  }

  fn stream_loading(&self) -> bool {
    self.streams.as_ref().is_some_and(|streams| streams.loading.is_some())
  }

  fn poll_stream(&mut self) -> AppResult<()> {
    let Some(streams) = &mut self.streams else { return Ok(()) };
    if streams.current.as_ref().is_some_and(|song| song.cache.failed(&song.token)) {
      return Err(AppError::Audio("Audio stream interrupted".into()));
    }
    let Some(loading) = &streams.loading else { return Ok(()) };
    let (song, sound) = match loading.pending.ready.try_recv() {
      Ok(result) => result?,
      Err(mpsc::TryRecvError::Empty) => return Ok(()),
      Err(error) => return Err(AppError::Audio(error.to_string())),
    };
    let loading = streams.loading.take().unwrap();
    streams.current = Some(song);
    let duration = sound.total_duration().unwrap_or(loading.duration);
    let duration = if duration.is_zero() { Duration::MAX } else { duration };
    self.attach(sound, duration, loading.volume, true, loading.fade)?;
    if !loading.position.is_zero() { self.seek(loading.position)?; }
    Ok(())
  }

  fn unload(&mut self, fade: Duration) {
    self.prepare_next(None);
    self.retire(fade);
  }

  fn cut_leaving(&mut self) {
    self.leaving.clear();
  }

  fn play(&mut self, fade: Duration) {
    if let Some(deck) = &self.current {
      deck.control.steer(Course::Rise, fade);
    }
  }

  fn pause(&mut self, fade: Duration) {
    if let Some(deck) = &self.current {
      deck.control.steer(Course::Hold, fade);
    }
    // a track still fading out goes silent no later than the paused one
    for deck in &self.leaving {
      if deck.control.length() > fade {
        deck.control.steer(Course::End, fade);
      }
    }
  }

  fn seek(&mut self, position: Duration) -> AppResult<()> {
    if let Some(loading) = self.streams.as_mut().and_then(|streams| streams.loading.as_mut()) {
      loading.position = position;
      return Ok(());
    }
    let Some(deck) = &self.current else { return Ok(()) };
    if let Some(reader) = self.streams.as_ref()
      .and_then(|streams| streams.current.as_ref())
      .and_then(|song| song.seek_reader.as_ref())
    {
      reader.interrupt_for_seek();
    }
    deck
      .player
      .try_seek(position)
      .map_err(|error| AppError::Audio(format!("cannot seek: {error}")))
  }

  fn position(&self) -> Duration {
    if let Some(loading) = self.streams.as_ref().and_then(|streams| streams.loading.as_ref()) {
      return loading.position;
    }
    self
      .current
      .as_ref()
      .map(|deck| deck.control.position())
      .unwrap_or_default()
  }

  fn finished(&self) -> bool {
    self.current.as_ref().is_some_and(|deck| deck.player.empty())
  }

  fn set_volume(&mut self, volume: Volume) {
    if let Some(loading) = self.streams.as_mut().and_then(|streams| streams.loading.as_mut()) {
      loading.volume = volume;
    }
    for deck in self.decks() {
      deck.player.set_volume(volume.gain());
    }
  }

  fn fade_tail(&mut self, length: Duration) {
    if let Some(deck) = &self.current {
      deck.control.set_tail(length);
    }
  }
}

fn source(track: &Track) -> AppResult<Box<dyn Source + Send>> {
  if track.path.starts_with(FIXTURE_PREFIX) {
    // two octaves of semitones from A3, so neighbouring fixture tracks sound different
    let semitone = (track.id.0 % 24) as f32;
    let tone = SineWave::new(220.0 * 2f32.powf(semitone / 12.0))
      .amplify(0.15)
      .take_duration(Duration::from_millis(track.duration_ms.into()));
    return Ok(Box::new(tone));
  }
  opus::open(Path::new(&track.path)).map_err(|error| AppError::Audio(format!("{}: {error}", track.path)))
}
