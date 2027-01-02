//! Composition root: parses the launch flags, wires infrastructure into the use cases and registers IPC.

mod application;
mod domain;
mod infrastructure;
mod interface;
mod scenario;

use std::fs;
use std::sync::Arc;

use clap::Parser;
use tauri::Manager;
use tauri_plugin_decorum::WebviewWindowExt;
use tauri_specta::{Builder, Event, collect_commands, collect_events};

use crate::application::covers::CoverService;
use crate::application::downloads::DownloadService;
use crate::application::library::LibraryService;
use crate::application::lyrics::LyricsService;
use crate::application::pins::PinService;
use crate::application::playback::{PlaybackService, player_channel};
use crate::application::playlists::PlaylistService;
use crate::application::ports::{SettingsStore, WindowSettingsStore};
use crate::application::tag_search::TagSearchService;
use crate::application::tags::TagService;
#[cfg(feature = "transcription")]
use crate::application::transcription::TranscriptionService;
use crate::domain::library::FolderPath;
use crate::domain::playback::Volume;
use crate::domain::playlist::PlaylistName;
use crate::domain::tags::SongTags;
use crate::infrastructure::audio;
use crate::infrastructure::covers::CoverStore;
use crate::infrastructure::files::LocalAudioFiles;
use crate::infrastructure::folder_monitor::FolderMonitor;
use crate::infrastructure::lrclib::Lrclib;
use crate::infrastructure::media::YtDlpMedia;
use crate::infrastructure::preview_audio::PreviewAudioCache;
use crate::infrastructure::sqlite::SqliteStore;
use crate::infrastructure::tag_sources::{
  AcoustId, Bandcamp, CoverDownloads, Deezer, Itunes, MusicBrainz, YoutubeMusic,
};
use crate::infrastructure::tools::ToolKit;
use crate::interface::cli::{AUTOSTART_FLAG, Cli};
use crate::interface::commands::{self, AppState};
use crate::interface::events::{self, TauriNotifier};
use crate::interface::preview_audio;
use crate::interface::song_link::{self, PendingSongLinks, SongLink};
use crate::interface::window;

/// Single registry of every command and event, used at runtime and to generate `src/bindings.ts`.
fn specta_builder() -> Builder<tauri::Wry> {
  Builder::<tauri::Wry>::new()
    // views are serialize-only, so one TS type per Rust type is enough
    .disable_serde_phases()
    .constant("PLAYLIST_NAME_MAX_CHARS", PlaylistName::MAX_CHARS)
    .constant("VOLUME_MAX", Volume::MAX)
    .constant("PLAYBACK_FADE_MS", application::playback::FADE_MS)
    .constant("TRACK_NUMBER_MAX", SongTags::MAX_NUMBER)
    .constant("CHAPTER_EXTENSIONS", infrastructure::chapters::extensions())
    .constant("AUDIO_EXTENSIONS", infrastructure::files::AUDIO_EXTENSIONS)
    .commands(collect_commands![
      commands::get_scenario,
      commands::list_folders,
      commands::get_folder,
      commands::import_candidate,
      commands::import_song,
      commands::add_folder,
      commands::remove_folder,
      commands::set_folder_hidden,
      commands::scan_library,
      commands::list_tracks,
      commands::list_albums,
      commands::get_album,
      commands::list_artists,
      commands::list_genres,
      commands::get_artist_genres,
      commands::get_artist_writers,
      commands::get_genre_tracks,
      commands::get_artist,
      commands::list_playlists,
      commands::get_home,
      commands::get_playlist,
      commands::playlists_with_track,
      commands::create_playlist,
      commands::edit_playlist,
      commands::import_cover,
      commands::set_artist_cover,
      commands::cover_color,
      commands::cover_palette,
      commands::search_tags,
      commands::import_found_cover,
      commands::track_tags,
      commands::track_file_info,
      commands::track_chapters,
      commands::chapter_preview_file,
      commands::edit_track_chapters,
      commands::edit_track,
      commands::edit_album,
      commands::edit_artist,
      commands::rename_genre,
      commands::add_to_genre,
      commands::copy_track_files,
      commands::prepare_track_drag,
      commands::drag_track_files,
      commands::recycle_track_files,
      commands::delete_playlist,
      commands::pin,
      commands::unpin,
      commands::move_pin,
      commands::add_to_playlist,
      commands::remove_from_playlist,
      commands::move_playlist_track,
      commands::get_player_state,
      commands::play,
      commands::play_linked_track,
      song_link::take_song_links,
      song_link::reveal_for_song_search,
      commands::enqueue_tracks,
      commands::queue_online,
      commands::play_queue_entry,
      commands::remove_from_queue,
      commands::toggle_playback,
      commands::set_playback_preview,
      commands::next_track,
      commands::previous_track,
      commands::seek,
      commands::set_volume,
      commands::adjust_volume,
      commands::set_muted,
      commands::set_shuffle,
      commands::set_repeat,
      commands::set_fades,
      commands::set_discord_status,
      commands::set_crossfade,
      commands::get_window_settings,
      commands::set_close_to_tray,
      commands::set_start_hidden,
      commands::get_download_settings,
      commands::get_disabled_sources,
      commands::set_disabled_sources,
      commands::set_download_folder,
      commands::check_download_folder,
      commands::get_download_tools,
      commands::prepare_downloads,
      commands::update_download_tools,
      commands::cancel_download_tools,
      commands::preview_download,
      commands::preview_playlist_download,
      commands::preview_spotify_profile,
      commands::start_playlist_download,
      commands::search_downloads,
      commands::search_download_song_page,
      commands::download_song_audio,
      commands::search_download_playlists,
      commands::download_playlist_track_counts,
      commands::stream_download,
      commands::start_download,
      commands::list_downloads,
      commands::dismiss_download,
      commands::clear_finished_downloads,
      commands::track_lyrics,
      commands::search_lyrics,
      commands::lyrics_matches,
      commands::lrclib_lyrics,
      commands::save_lyrics,
      commands::lyric_languages,
      commands::start_transcription,
      commands::transcription_stage,
      commands::list_transcriptions,
      commands::dismiss_transcription,
      commands::cancel_transcription,
      commands::cancel_transcription_download,
      commands::download_qwen,
      commands::cancel_download,
    ])
    .events(collect_events![
      events::PlayerStateChanged,
      events::PlaybackProgress,
      events::PlaybackFailed,
      events::SongLinkReceived,
      events::LibraryChanged,
      events::HistoryChanged,
      events::ScanProgress,
      events::DownloadsChanged,
      events::ToolsChanged,
    ])
}

const BINDINGS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/bindings.ts");

fn export_bindings(builder: &Builder<tauri::Wry>) {
  builder
    .export(
      specta_typescript::Typescript::default()
        .header("// @ts-nocheck\n// Generated by tauri-specta from src-tauri, do not edit.\n"),
      BINDINGS,
    )
    .expect("failed to export typescript bindings");
  let source = fs::read_to_string(BINDINGS).expect("failed to read exported bindings");
  fs::write(BINDINGS, two_space_indent(&source)).expect("failed to reindent exported bindings");
}

/// The exporter indents with tabs and 4 spaces; the project uses 2 spaces per level.
fn two_space_indent(source: &str) -> String {
  source
    .lines()
    .map(|line| {
      let body = line.trim_start_matches(['\t', ' ']);
      let indent = &line[..line.len() - body.len()];
      let levels = indent.chars().map(|c| if c == '\t' { 4 } else { 1 }).sum::<usize>() / 4;
      format!("{}{body}\n", "  ".repeat(levels))
    })
    .collect()
}

/// Port the dev build's WebView2 listens on for the Chrome DevTools Protocol, so the running app can be inspected and driven by scripts.
#[cfg(debug_assertions)]
const DEVTOOLS_PORT: u16 = 9222;

/// Opens the dev build's webview to the DevTools Protocol, unless the WebView2 arguments were set by hand.
#[cfg(debug_assertions)]
fn open_devtools_port() {
  const ARGUMENTS: &str = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
  if std::env::var_os(ARGUMENTS).is_none() {
    // SAFETY: called first thing in `run`, before any thread that could read the environment is started
    unsafe { std::env::set_var(ARGUMENTS, format!("--remote-debugging-port={DEVTOOLS_PORT}")) };
  }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  #[cfg(feature = "transcription")]
  if let Some(result) = infrastructure::transcription::run_worker_if_requested() {
    if let Err(error) = result {
      eprintln!("{error}");
      std::process::exit(1);
    }
    return;
  }
  #[cfg(debug_assertions)]
  open_devtools_port();
  let cli = Cli::parse();
  let scenario = cli.scenario();
  let builder = specta_builder();
  let preview_cache = Arc::new(PreviewAudioCache::default());
  let preview_protocol_cache = preview_cache.clone();

  #[cfg(debug_assertions)]
  export_bindings(&builder);

  tauri::Builder::default()
    .manage(PendingSongLinks::new(cli.song_link.as_deref().and_then(SongLink::parse)))
    .register_asynchronous_uri_scheme_protocol(preview_audio::SCHEME, move |_, request, responder| {
      let cache = preview_protocol_cache.clone();
      tauri::async_runtime::spawn_blocking(move || preview_audio::serve(cache, request, responder));
    })
    // first, so a second launch hands over to the running app before anything else of it starts
    .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
      if let Some(song) = args.iter().skip(1).find_map(|arg| SongLink::parse(arg)) {
        PendingSongLinks::receive(app, song);
      } else {
        window::reveal(app);
      }
    }))
    .plugin(tauri_plugin_deep_link::init())
    .plugin(tauri_plugin_autostart::Builder::new().arg(AUTOSTART_FLAG).build())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_clipboard_manager::init())
    .plugin(tauri_plugin_decorum::init())
    .plugin(tauri_plugin_process::init())
    .plugin(tauri_plugin_opener::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .invoke_handler(builder.invoke_handler())
    .on_window_event(|window, event| {
      if let Some(state) = window.try_state::<AppState>() {
        window::on_event(window, event, state.window_settings.as_ref());
      }
      if window.label() == window::MAIN
        && matches!(event, tauri::WindowEvent::Focused(true))
        && let Some(monitor) = window.try_state::<FolderMonitor>()
      {
        monitor.focused();
      }
      #[cfg(windows)]
      if let tauri::WindowEvent::ThemeChanged(theme) = event {
        interface::tray::retheme(window.app_handle(), *theme);
      }
    })
    .setup(move |app| {
      builder.mount_events(app);
      // the toolbar stands in for the title bar; on Windows decorum draws the window buttons into it, keeping snap layouts
      if let Some(window) = app.get_webview_window(window::MAIN) {
        window.create_overlay_titlebar()?;
        #[cfg(windows)]
        disable_browser_features(&window);
      }
      let data_dir = app.path().app_data_dir()?;
      fs::create_dir_all(&data_dir)?;
      let store = Arc::new(match scenario {
        Some(_) => SqliteStore::in_memory()?,
        None => SqliteStore::open(&data_dir.join("aio.db"))?,
      });
      let notifier = Arc::new(TauriNotifier(app.handle().clone()));
      let covers_dir = data_dir.join("covers");
      let tools = Arc::new(ToolKit::new(data_dir.join("tools")));
      let files = Arc::new(LocalAudioFiles::new(covers_dir.clone(), tools.clone()));
      // a scenario plays out on its own seeded library, without the user's music
      let system_folder = scenario
        .is_none()
        .then(|| app.path().audio_dir().ok())
        .flatten()
        .and_then(|dir| FolderPath::new(dir).ok());
      let library = Arc::new(LibraryService::new(
        store.clone(),
        store.clone(),
        files.clone(),
        notifier.clone(),
        system_folder,
      ));
      let playlists = Arc::new(PlaylistService::new(store.clone()));
      let pins = Arc::new(PinService::new(store.clone()));
      let cover_store = Arc::new(CoverStore::new(covers_dir));
      let covers = Arc::new(CoverService::new(cover_store.clone()));
      let music_dir = app.path().audio_dir().unwrap_or_else(|_| data_dir.join("downloads"));
      let media = Arc::new(YtDlpMedia::new(tools.clone(), preview_cache.clone()));
      let finder = Arc::new(YoutubeMusic::new());
      let sources = crate::infrastructure::song_sources::sources(media.clone(), finder.clone(), preview_cache.clone());
      let downloads = Arc::new(DownloadService::new(
        media,
        finder,
        sources,
        tools.clone(),
        store.clone(),
        library.clone(),
        store.clone(),
        playlists.clone(),
        notifier.clone(),
        music_dir,
      ));
      #[cfg(feature = "transcription")]
      let transcription = Some(Arc::new(TranscriptionService::new(store.clone(), tools, downloads.clone())));
      #[cfg(not(feature = "transcription"))]
      let transcription = None;
      // the downloads quitting cut short carry on where they stopped
      downloads.resume();

      let (player, inbox) = player_channel(store.playback_settings());
      let player = Arc::new(player);
      #[cfg(windows)]
      if let Some(window) = app.get_webview_window(window::MAIN) {
        interface::taskbar::attach(&window, player.clone());
        interface::media_session::attach(&window, player.clone());
      }
      #[cfg(windows)]
      interface::tray::attach(app.handle(), player.clone())?;
      // the window starts hidden, so a launch by Windows that stays in the tray never flashes it
      let start_hidden = cli.autostart && scenario.is_none() && store.window_settings().start_hidden;
      if !start_hidden {
        window::reveal(app.handle());
      }
      let (settings, player_queries, history, player_notifier) =
        (store.clone(), store.clone(), store.clone(), notifier.clone());
      let streams = downloads.clone();
      let cache = preview_cache.clone();
      audio::spawn(move |mut output| {
        output.connect_streams(streams, cache);
        PlaybackService::new(output, inbox, settings, player_queries, history, player_notifier).run()
      });
      let lyrics = Arc::new(LyricsService::new(
        files.clone(),
        Arc::new(Lrclib::new()),
        store.clone(),
        store.clone(),
        player.clone(),
      ));

      let tag_search = Arc::new(TagSearchService::new(
        vec![
          Arc::new(AcoustId::new()),
          Arc::new(MusicBrainz::new()),
          Arc::new(Itunes::russia()),
          Arc::new(Itunes::united_states()),
          Arc::new(Deezer::new()),
          Arc::new(Bandcamp::new()),
          Arc::new(YoutubeMusic::new()),
        ],
        store.clone(),
        Arc::new(CoverDownloads::new()),
        cover_store,
      ));
      let tags = Arc::new(TagService::new(
        files.clone(),
        files,
        store.clone(),
        store.clone(),
        lyrics.clone(),
        player.clone(),
        notifier.clone(),
      ));

      if scenario.is_none() {
        // before the first listing, so the system music folder is there from the first launch on
        if let Err(error) = library.keep_system_folder() {
          eprintln!("keeping the system music folder failed: {error}");
        }
        app.manage(FolderMonitor::start(library.clone()));
        let handle = app.handle().clone();
        events::LibraryChanged::listen(app.handle(), move |_| {
          if let Some(monitor) = handle.try_state::<FolderMonitor>() {
            monitor.folders_changed();
          }
        });
      }
      if let Some(scenario) = scenario {
        scenario::seed(scenario, store.as_ref(), store.as_ref(), &playlists, store.as_ref())?;
        scenario::start(scenario, &player, store.as_ref())?;
      }
      app.manage(AppState {
        library,
        playlists,
        pins,
        covers,
        tags,
        tag_search,
        lyrics,
        transcription,
        downloads,
        queries: store.clone(),
        player,
        window_settings: store,
        scenario,
        #[cfg(windows)]
        drag_preparation: Default::default(),
      });
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}

/// Turns off what the webview does as a browser: its shortcuts, such as Ctrl+F opening a find bar over the app's own
/// search, Ctrl+P printing and F5 reloading, and its autofill, which offers values once typed into fields over the
/// app's own forms; the developer tools stay reachable through Shift and right-click in dev builds.
#[cfg(windows)]
fn disable_browser_features(window: &tauri::WebviewWindow) {
  use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings4;
  use windows_core::Interface;

  let result = window.with_webview(|webview| {
    // SAFETY: the controller belongs to this live webview and is used on its own thread inside the callback
    let disabled = unsafe {
      webview
        .controller()
        .CoreWebView2()
        .and_then(|core| core.Settings())
        .and_then(|settings| settings.cast::<ICoreWebView2Settings4>())
        .and_then(|settings| {
          settings.SetAreBrowserAcceleratorKeysEnabled(false)?;
          settings.SetIsGeneralAutofillEnabled(false)?;
          settings.SetIsPasswordAutosaveEnabled(false)
        })
    };
    if let Err(error) = disabled {
      eprintln!("browser features stay on: {error}");
    }
  });
  if let Err(error) = result {
    eprintln!("browser features stay on: {error}");
  }
}

#[cfg(test)]
mod tests {
  /// `pnpm bindings` runs this to regenerate the frontend bindings without starting the app.
  #[test]
  fn export_bindings() {
    super::export_bindings(&super::specta_builder());
  }
}
