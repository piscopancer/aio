import {
  MutationCache,
  QueryCache,
  QueryClient,
  infiniteQueryOptions,
  mutationOptions,
  queryOptions,
  skipToken,
} from '@tanstack/react-query'
import { getVersion } from '@tauri-apps/api/app'
import { disable, enable, isEnabled } from '@tauri-apps/plugin-autostart'
import { readText } from '@tauri-apps/plugin-clipboard-manager'
import {
  type AlbumEdit,
  type AlbumId,
  type ArtistEdit,
  type ArtistId,
  type DownloadId,
  type DownloadRequest,
  type FolderId,
  type LyricsOrigin,
  type PinTarget,
  type Playlist,
  type PlaylistDetail,
  type PlaylistId,
  type PlaylistPreview,
  type SearchLyrics,
  type Service,
  type SongSearchCursor,
  type TagSearchQuery,
  type Tool,
  type TrackEdit,
  type TrackId,
  type TranscriptionMode,
  type TranscriptionStage,
  type WindowSettings,
} from '@/bindings'
import { toast } from 'sonner'
import { reportError } from '@/lib/errors'
import { plural } from '@/lib/format'
import { type CommandError, type LibraryDetailKind, commands, isMissingLibraryDetail, unwrap } from '@/lib/ipc'

declare module '@tanstack/react-query' {
  interface Register {
    defaultError: CommandError
    /** `inline` queries show their error where they are used instead of as a toast. */
    queryMeta: { inline?: boolean; redirectOnMissing?: LibraryDetailKind }
  }
}

/** Library data is made stale by backend events, so nothing refetches on its own. */
export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  queryCache: new QueryCache({
    onError: (error, query) => {
      if (query.meta?.inline === true || isMissingLibraryDetail(error, query.meta?.redirectOnMissing)) return
      reportError(error)
    },
  }),
  mutationCache: new MutationCache({ onError: (error) => reportError(error) }),
})

/** How long the results of a search by name for a download count as fresh. */
const SEARCH_FRESH_MS = 5 * 60 * 1000

const PLAYLIST_PREVIEW_CONCURRENCY = 4
const playlistPreviewWaiters: Array<{ link: string; signal: AbortSignal; ready: () => void }> = []
let activePlaylistPreviews = 0

/** An opened playlist gets the next free slot if its background request is still queued. */
export function prioritizePlaylistPreview(link: string) {
  const index = playlistPreviewWaiters.findIndex((entry) => entry.link === link && !entry.signal.aborted)
  if (index <= 0) return
  const [entry] = playlistPreviewWaiters.splice(index, 1)
  if (entry !== undefined) playlistPreviewWaiters.unshift(entry)
}

/** Share one metadata request between the search card and the opened playlist. */
async function lookupPlaylistPreview(link: string, signal: AbortSignal) {
  if (activePlaylistPreviews < PLAYLIST_PREVIEW_CONCURRENCY) activePlaylistPreviews += 1
  else await new Promise<void>((ready) => playlistPreviewWaiters.push({ link, signal, ready }))

  try {
    signal.throwIfAborted()
    return await unwrap(commands.previewPlaylistDownload(link))
  } finally {
    // Hand the slot directly to the next waiter, including when a queued search was cancelled.
    const next = playlistPreviewWaiters.shift()
    if (next === undefined) activePlaylistPreviews -= 1
    else next.ready()
  }
}

/** Key roots; the library root covers every view a scan can change, playlists included. */
const roots = {
  library: ['library'],
  playlists: ['library', 'playlists'],
  downloads: ['downloads'],
  lyrics: ['lyrics'],
  transcriptions: ['transcriptions'],
} as const

const searchLyricsKey = [...roots.library, 'search-lyrics'] as const
const TRANSCRIPTION_POLL_MS = 300

export function isTranscriptionRunning(stage: Pick<TranscriptionStage, 'kind'> | null | undefined) {
  return (
    stage?.kind === 'installing' ||
    stage?.kind === 'preparing' ||
    stage?.kind === 'recognizing' ||
    stage?.kind === 'cancelling'
  )
}

function refreshTranscriptions() {
  return queryClient.invalidateQueries({ queryKey: roots.transcriptions })
}

async function refreshLyrics(id?: TrackId) {
  const queryKey = id === undefined ? roots.lyrics : queries.lyrics(id).queryKey
  await queryClient.cancelQueries({ queryKey })
  await queryClient.invalidateQueries({ queryKey })
}

export const queries = {
  appVersion: () => queryOptions({ queryKey: ['appVersion'], queryFn: () => getVersion() }),
  /** Whether Windows starts the app at sign-in, as its startup list holds it; the user may change it there too. */
  autostart: () => queryOptions({ queryKey: ['autostart'], queryFn: () => isEnabled(), staleTime: 0 }),
  windowSettings: () => queryOptions({ queryKey: ['windowSettings'], queryFn: () => commands.getWindowSettings() }),
  scenario: () => queryOptions({ queryKey: ['scenario'], queryFn: () => commands.getScenario() }),
  folders: () =>
    queryOptions({ queryKey: [...roots.library, 'folders'], queryFn: () => unwrap(commands.listFolders()) }),
  folder: (id: FolderId) =>
    queryOptions({ queryKey: [...roots.library, 'folders', id], queryFn: () => unwrap(commands.getFolder(id)) }),
  tracks: () => queryOptions({ queryKey: [...roots.library, 'tracks'], queryFn: () => unwrap(commands.listTracks(null)) }),
  tracksWithFileCreationTimes: () =>
    queryOptions({
      queryKey: [...roots.library, 'tracks', 'file-creation-times'],
      queryFn: () => unwrap(commands.listTracks(true)),
    }),
  albums: () => queryOptions({ queryKey: [...roots.library, 'albums'], queryFn: () => unwrap(commands.listAlbums()) }),
  album: (id: AlbumId) =>
    queryOptions({ queryKey: [...roots.library, 'albums', id], queryFn: () => unwrap(commands.getAlbum(id)) }),
  artists: () =>
    queryOptions({ queryKey: [...roots.library, 'artists'], queryFn: () => unwrap(commands.listArtists()) }),
  genres: () => queryOptions({ queryKey: [...roots.library, 'genres'], queryFn: () => unwrap(commands.listGenres()) }),
  artistGenres: (artist: string | undefined, exclude: TrackId) =>
    queryOptions({
      queryKey: [...roots.library, 'artistGenres', artist, exclude],
      queryFn: artist ? () => unwrap(commands.getArtistGenres(artist, exclude)) : skipToken,
    }),
  genreTracks: (name: string) =>
    queryOptions({ queryKey: [...roots.library, 'genre', name], queryFn: () => unwrap(commands.getGenreTracks(name)) }),
  artist: (id: ArtistId) =>
    queryOptions({ queryKey: [...roots.library, 'artists', id], queryFn: () => unwrap(commands.getArtist(id)) }),
  playlists: () => queryOptions({ queryKey: [...roots.playlists], queryFn: () => unwrap(commands.listPlaylists()) }),
  /** What was played last and the songs added last; under the library root, as it lists the library's songs. */
  home: () => queryOptions({ queryKey: [...roots.library, 'home'], queryFn: () => unwrap(commands.getHome()) }),
  playlist: (id: PlaylistId) =>
    queryOptions({ queryKey: [...roots.playlists, id], queryFn: () => unwrap(commands.getPlaylist(id)) }),
  /** The playlists that already hold the song; under the playlists root, so adding or removing songs refetches it. */
  playlistsWithTrack: (trackId: TrackId) =>
    queryOptions({
      queryKey: [...roots.playlists, 'withTrack', trackId],
      queryFn: () => unwrap(commands.playlistsWithTrack(trackId)),
    }),
  /** Every download of the session; `DownloadsChanged` events replace it. */
  downloads: () => queryOptions({ queryKey: [...roots.downloads, 'list'], queryFn: () => commands.listDownloads() }),
  transcriptions: () =>
    queryOptions({
      queryKey: [...roots.transcriptions, 'list'],
      queryFn: () => commands.listTranscriptions(),
      refetchInterval: ({ state }) =>
        state.data?.some(({ stage }) => isTranscriptionRunning(stage)) ? TRANSCRIPTION_POLL_MS : false,
      refetchIntervalInBackground: true,
    }),
  transcription: (trackId: TrackId) =>
    queryOptions({
      queryKey: [...roots.transcriptions, 'track', trackId],
      queryFn: () => commands.transcriptionStage(trackId),
      staleTime: 0,
      refetchInterval: ({ state }) => isTranscriptionRunning(state.data?.stage) ? TRANSCRIPTION_POLL_MS : false,
      meta: { inline: true },
    }),
  /** Versions of the download tools; `ToolsChanged` events replace it. */
  downloadTools: () =>
    queryOptions({ queryKey: [...roots.downloads, 'tools'], queryFn: () => unwrap(commands.getDownloadTools()) }),
  /** Installs missing tools once per session, the first time a download dialog opens. */
  prepareDownloads: () =>
    queryOptions({
      queryKey: [...roots.downloads, 'prepare'],
      queryFn: () => unwrap(commands.prepareDownloads()),
      meta: { inline: true },
    }),
  downloadSettings: () =>
    queryOptions({ queryKey: [...roots.downloads, 'settings'], queryFn: () => commands.getDownloadSettings() }),
  disabledSources: () =>
    queryOptions({ queryKey: [...roots.downloads, 'disabledSources'], queryFn: () => unwrap(commands.getDisabledSources()) }),
  /** Where a download folder stands relative to the library; null is the folder from the settings. */
  downloadFolder: (folder: string | null) =>
    queryOptions({
      queryKey: [...roots.downloads, 'folder', folder],
      queryFn: () => unwrap(commands.checkDownloadFolder(folder)),
      staleTime: 0,
    }),
  /** Text on the clipboard, or null when it holds none; read again while the download dialog waits for a link. */
  clipboardText: () =>
    queryOptions({
      queryKey: [...roots.downloads, 'clipboard'],
      // reading fails when the clipboard holds an image or nothing at all
      queryFn: () => readText().catch(() => null),
      staleTime: 0,
    }),
  /** A few harmonious dark colours of a cover image, strongest first, which the lyrics background and the page headers flow with; a missing image gives none. */
  coverPalette: (file: string | null) =>
    queryOptions({
      queryKey: ['coverPalette', file],
      queryFn: () => (file === null ? null : unwrap(commands.coverPalette(file))),
      meta: { inline: true },
    }),
  /** Lyrics of a song, refreshed after tag and lyrics edits. */
  lyrics: (id: TrackId) =>
    queryOptions({
      queryKey: [...roots.lyrics, id],
      queryFn: async () => {
        const lyrics = await unwrap(commands.trackLyrics(id))
        if (
          (lyrics.kind === 'plain' || lyrics.kind === 'synced') &&
          lyrics.origin.kind === 'lrclib' &&
          !queryClient.getQueryData<SearchLyrics[]>(searchLyricsKey)?.some((entry) => entry.trackId === id)
        ) {
          void queryClient.invalidateQueries({ queryKey: searchLyricsKey })
        }
        return lyrics
      },
      staleTime: Infinity,
      retry: false,
      meta: { inline: true },
    }),
  searchLyrics: () =>
    queryOptions({
      queryKey: searchLyricsKey,
      queryFn: () => unwrap(commands.searchLyrics()),
      meta: { inline: true },
    }),
  lyricsMatches: (id: TrackId) =>
    queryOptions({
      queryKey: [...roots.lyrics, id, 'matches'],
      queryFn: () => unwrap(commands.lyricsMatches(id)),
      staleTime: SEARCH_FRESH_MS,
      meta: { inline: true },
    }),
  /** What LRCLIB has for a song whose file holds other lyrics, null when it has nothing different. */
  lrclibLyrics: (id: TrackId) =>
    queryOptions({
      // under the key of the song's lyrics, so whatever refreshes those refreshes this as well
      queryKey: [...roots.lyrics, id, 'lrclib'],
      queryFn: () => unwrap(commands.lrclibLyrics(id)),
      staleTime: Infinity,
      retry: false,
      meta: { inline: true },
    }),
  /** Tags of a song file for the edit dialog, read afresh each time it opens. */
  trackTags: (id: TrackId) =>
    queryOptions({
      queryKey: [...roots.library, 'tags', id],
      queryFn: () => unwrap(commands.trackTags(id)),
      staleTime: 0,
      meta: { inline: true },
    }),
  trackFileInfo: (id: TrackId) =>
    queryOptions({
      queryKey: [...roots.library, 'file-info', id],
      queryFn: () => unwrap(commands.trackFileInfo(id)),
      staleTime: 0,
    }),
  trackChapters: (id: TrackId | undefined) =>
    queryOptions({
      queryKey: [...roots.library, 'chapters', id],
      queryFn:
        id === undefined
          ? skipToken
          : ({ signal }) => {
              signal.throwIfAborted()
              return unwrap(commands.trackChapters(id))
            },
      meta: { inline: true },
    }),
  downloadPreview: (link: string) =>
    queryOptions({
      queryKey: [...roots.downloads, 'preview', link],
      queryFn: () => unwrap(commands.previewDownload(link)),
      meta: { inline: true },
    }),
  downloadPlaylistPreview: (link: string) =>
    queryOptions({
      queryKey: [...roots.downloads, 'playlist-preview', link],
      queryFn: ({ signal }) => lookupPlaylistPreview(link, signal),
      staleTime: SEARCH_FRESH_MS,
      meta: { inline: true },
    }),
  downloadSpotifyProfile: (link: string) =>
    queryOptions({
      queryKey: [...roots.downloads, 'spotify-profile', link],
      queryFn: () => unwrap(commands.previewSpotifyProfile(link)),
      staleTime: SEARCH_FRESH_MS,
      meta: { inline: true },
    }),
  downloadPlaylistSearch: (query: string) =>
    queryOptions({
      queryKey: [...roots.downloads, 'playlist-search', query],
      queryFn: () => unwrap(commands.searchDownloadPlaylists(query)),
      staleTime: SEARCH_FRESH_MS,
    }),
  /** Songs and videos on YouTube Music found by a typed name for the download dialog; kept a while, so going back to the results shows them at once. */
  downloadSearch: (query: string) =>
    queryOptions({
      queryKey: [...roots.downloads, 'search', query],
      queryFn: () => unwrap(commands.searchDownloads(query)),
      staleTime: SEARCH_FRESH_MS,
      meta: { inline: true },
    }),
  downloadSongAudio: (link: string) =>
    queryOptions({
      queryKey: [...roots.downloads, 'song-audio', link],
      queryFn: () => unwrap(commands.downloadSongAudio(link)),
      staleTime: SEARCH_FRESH_MS,
      retry: false,
      meta: { inline: true },
    }),
  downloadSongPages: (query: string, service: Service) =>
    infiniteQueryOptions({
      queryKey: [...roots.downloads, 'song-pages', service, query],
      queryFn: ({ pageParam }) => unwrap(commands.searchDownloadSongPage(query, service, pageParam)),
      initialPageParam: null as SongSearchCursor | null,
      getNextPageParam: (page, pages) =>
        pages.slice(0, -1).some((previous) => JSON.stringify(previous.next) === JSON.stringify(page.next))
          ? undefined
          : page.next,
      retry: false,
      meta: { inline: true },
      staleTime: SEARCH_FRESH_MS,
    }),
  /** Playback address for a found song, refreshed because temporary audio can be evicted. */
  downloadStream: (link: string) =>
    queryOptions({
      queryKey: [...roots.downloads, 'stream', link],
      queryFn: () => unwrap(commands.streamDownload(link)),
      staleTime: 0,
    }),
}

/** Marks every library view stale, used when the backend reports a library change. */
export function invalidateLibrary() {
  return queryClient.invalidateQueries({ queryKey: roots.library })
}

/** Refetches the playlists, as after one of them changed or was played. */
export function invalidatePlaylists() {
  return queryClient.invalidateQueries({ queryKey: roots.playlists })
}

/** Puts the window settings the backend saved into the cache. */
const keepWindowSettings = (settings: WindowSettings) =>
  queryClient.setQueryData(queries.windowSettings().queryKey, settings)

export const mutations = {
  setAutostart: () =>
    mutationOptions({
      mutationFn: (on: boolean) => (on ? enable() : disable()),
      onSuccess: (_, on) => queryClient.setQueryData(queries.autostart().queryKey, on),
    }),
  setCloseToTray: () =>
    mutationOptions({
      mutationFn: (on: boolean) => unwrap(commands.setCloseToTray(on)),
      onSuccess: keepWindowSettings,
    }),
  setStartHidden: () =>
    mutationOptions({
      mutationFn: (on: boolean) => unwrap(commands.setStartHidden(on)),
      onSuccess: keepWindowSettings,
    }),
  addFolder: () => mutationOptions({ mutationFn: (path: string) => unwrap(commands.addFolder(path)) }),
  removeFolder: () => mutationOptions({ mutationFn: (path: string) => unwrap(commands.removeFolder(path)) }),
  setFolderHidden: () =>
    mutationOptions({
      mutationFn: ({ path, hidden }: { path: string; hidden: boolean }) =>
        unwrap(commands.setFolderHidden(path, hidden)),
    }),
  scan: () => mutationOptions({ mutationFn: () => unwrap(commands.scanLibrary()) }),
  setDisabledSources: () =>
    mutationOptions({
      mutationFn: (sources: Service[]) => unwrap(commands.setDisabledSources(sources)),
      onSuccess: (sources) => {
        queryClient.setQueryData(queries.disabledSources().queryKey, sources)
      },
    }),
  setDownloadFolder: () =>
    mutationOptions({
      mutationFn: (folder: string | null) => unwrap(commands.setDownloadFolder(folder)),
      onSuccess: (settings) => {
        queryClient.setQueryData(queries.downloadSettings().queryKey, settings)
        return queryClient.invalidateQueries({ queryKey: [...roots.downloads, 'folder'] })
      },
    }),
  updateDownloadTools: () => mutationOptions({ mutationFn: () => unwrap(commands.updateDownloadTools()) }),
  cancelDownloadTools: () =>
    mutationOptions({ mutationFn: () => unwrap(commands.cancelDownloadTools()) }),
  downloadQwen: () =>
    mutationOptions({
      mutationKey: [...roots.downloads, 'qwen', 'start'],
      mutationFn: (tool: Tool) => unwrap(commands.downloadQwen(tool)),
    }),
  cancelTranscriptionDownload: () =>
    mutationOptions({
      mutationKey: [...roots.downloads, 'qwen', 'cancel'],
      mutationFn: (tool: Tool) => unwrap(commands.cancelTranscriptionDownload(tool)),
    }),
  startDownload: (videoUrl: string, { resolveMissingArtists = false } = {}) =>
    mutationOptions({
      mutationKey: [...roots.downloads, 'start', videoUrl],
      mutationFn: async (request: DownloadRequest) => {
        if (resolveMissingArtists && request.artists.length === 0) {
          const { artists } = await queryClient.fetchQuery(queries.downloadPreview(request.videoUrl))
          return unwrap(commands.startDownload({ ...request, artists }))
        }
        return unwrap(commands.startDownload(request))
      },
      onSuccess: (_, { title }) => toast(`Downloading ${title}`),
    }),
  startPlaylistDownload: (link: string) =>
    mutationOptions({
      mutationKey: [...roots.downloads, 'start-playlist', link],
      mutationFn: ({
        preview,
        folder,
        destination,
        savePlaylist,
      }: {
        preview: PlaylistPreview
        folder: string | null
        destination: PlaylistId | null
        savePlaylist: boolean | null
      }) => unwrap(commands.startPlaylistDownload(preview, folder, destination, savePlaylist)),
      onSuccess: (count) => {
        if (count > 0) toast(`Queued ${plural(count, 'song')}`)
      },
    }),
  dismissDownload: () => mutationOptions({ mutationFn: (id: DownloadId) => commands.dismissDownload(id) }),
  clearFinishedDownloads: () => mutationOptions({ mutationFn: () => unwrap(commands.clearFinishedDownloads()) }),
  cancelDownload: () => mutationOptions({ mutationFn: (id: DownloadId) => commands.cancelDownload(id) }),
  startTranscription: () =>
    mutationOptions({
      mutationFn: ({ trackId, mode }: { trackId: TrackId; mode: TranscriptionMode }) =>
        commands.startTranscription(trackId, mode),
      onSuccess: refreshTranscriptions,
    }),
  cancelTranscription: (trackId: TrackId) =>
    mutationOptions({
      mutationFn: () => commands.cancelTranscription(trackId),
      onSuccess: refreshTranscriptions,
    }),
  dismissTranscription: () =>
    mutationOptions({
      mutationFn: (trackId: TrackId) => commands.dismissTranscription(trackId),
      onSuccess: () => queryClient.invalidateQueries(queries.transcriptions()),
    }),
  clearFinishedTranscriptions: () =>
    mutationOptions({
      mutationFn: (trackIds: TrackId[]) => Promise.all(trackIds.map(commands.dismissTranscription)),
      onSettled: () => queryClient.invalidateQueries(queries.transcriptions()),
    }),
  createPlaylist: () =>
    mutationOptions({
      mutationFn: ({ name, ownCover }: Pick<Playlist, 'name' | 'ownCover'>) =>
        unwrap(commands.createPlaylist(name, ownCover)),
      onSettled: invalidatePlaylists,
    }),
  editPlaylist: () =>
    mutationOptions({
      mutationFn: ({ id, name, ownCover }: Pick<Playlist, 'id' | 'name' | 'ownCover'>) =>
        unwrap(commands.editPlaylist(id, name, ownCover)),
      onSettled: invalidatePlaylists,
    }),
  /** Stores a square copy of a picked image file and resolves to the copy's path, ready to become a cover. */
  importCover: () => mutationOptions({ mutationFn: (file: string) => unwrap(commands.importCover(file)) }),
  setArtistCover: () =>
    mutationOptions({
      mutationFn: ({ id, cover }: { id: ArtistId; cover: string | null }) => unwrap(commands.setArtistCover(id, cover)),
    }),
  /** Variants of a song's tags from online music databases, looked up by the tags its edit form holds now. */
  searchTags: () =>
    mutationOptions({
      mutationFn: ({ id, query }: { id: TrackId; query: TagSearchQuery }) => unwrap(commands.searchTags(id, query)),
    }),
  /** Downloads a cover the tag search found and stores it, giving the path the edit form sets. */
  importFoundCover: () => mutationOptions({ mutationFn: (url: string) => unwrap(commands.importFoundCover(url)) }),
  editTrack: () =>
    mutationOptions({
      mutationFn: ({ id, edit }: { id: TrackId; edit: TrackEdit }) => unwrap(commands.editTrack(id, edit)),
      onSuccess: (_, { edit }) => toast.success(`Saved ${edit.title.trim() || 'the song'}`),
      // the lyrics live outside the library queries, and an edit may have changed them
      onSettled: (_, __, { id }) => Promise.all([invalidateLibrary(), refreshLyrics(id)]),
    }),
  editAlbum: () =>
    mutationOptions({
      mutationFn: ({ id, edit }: { id: AlbumId; edit: AlbumEdit }) => unwrap(commands.editAlbum(id, edit)),
      onSettled: async (outcome) => {
        if (outcome?.kind === 'saved') await refreshLyrics()
      },
    }),
  editArtist: () =>
    mutationOptions({
      mutationFn: ({ id, edit }: { id: ArtistId; edit: ArtistEdit }) => unwrap(commands.editArtist(id, edit)),
      onSettled: async (outcome) => {
        if (outcome?.kind === 'saved') await refreshLyrics()
      },
    }),
  renameGenre: () =>
    mutationOptions({
      mutationFn: ({ name, newName }: { name: string; newName: string }) => unwrap(commands.renameGenre(name, newName)),
      onSettled: invalidateLibrary,
    }),
  addToGenre: () =>
    mutationOptions({
      mutationFn: ({ name, trackIds }: { name: string; trackIds: TrackId[] }) =>
        unwrap(commands.addToGenre(name, trackIds)),
      onSettled: invalidateLibrary,
    }),
  /** Writes lyrics into the song's file over those it holds. */
  saveLyrics: () =>
    mutationOptions({
      mutationFn: ({ id, text, origin }: { id: TrackId; text: string; origin: LyricsOrigin }) =>
        unwrap(commands.saveLyrics(id, text, origin)),
      onSettled: (_, __, { id }) =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: queries.lyrics(id).queryKey }),
          queryClient.invalidateQueries({ queryKey: searchLyricsKey }),
        ]),
    }),
  deletePlaylist: () =>
    mutationOptions({
      mutationFn: (id: PlaylistId) => unwrap(commands.deletePlaylist(id)),
      onSettled: invalidatePlaylists,
    }),
  pin: () =>
    mutationOptions({ mutationFn: (target: PinTarget) => unwrap(commands.pin(target)), onSettled: invalidateLibrary }),
  unpin: () =>
    mutationOptions({
      mutationFn: (target: PinTarget) => unwrap(commands.unpin(target)),
      onSettled: invalidateLibrary,
    }),
  /** Moves a pin optimistically, so the dropped item does not jump back while the backend saves. */
  movePin: () =>
    mutationOptions({
      mutationFn: ({ target, to }: { target: PinTarget; to: number }) => unwrap(commands.movePin(target, to)),
      onMutate: async ({ target, to }) => {
        await queryClient.cancelQueries({ queryKey: roots.library })
        switch (target.kind) {
          case 'playlist':
            return void queryClient.setQueryData(
              queries.playlists().queryKey,
              (list) => list && repin(list, target.id, to),
            )
          case 'album':
            return void queryClient.setQueryData(
              queries.albums().queryKey,
              (list) => list && repin(list, target.id, to),
            )
          case 'artist':
            return void queryClient.setQueryData(
              queries.artists().queryKey,
              (list) => list && repin(list, target.id, to),
            )
          default:
            return target satisfies never
        }
      },
      onSettled: invalidateLibrary,
    }),
  /** Adds tracks the playlist lacks and tells how many it already had. */
  addToPlaylist: () =>
    mutationOptions({
      mutationFn: ({ id, trackIds }: { id: PlaylistId; name: string; trackIds: TrackId[] }) =>
        unwrap(commands.addToPlaylist(id, trackIds)),
      onSuccess: ({ added, skipped }, { name }) => {
        if (skipped === 0) toast.success(`Added to ${name}`)
        else if (added === 0) toast.info(`Already in ${name}`)
        else toast.success(`Added ${plural(added, 'song')} to ${name}, skipped ${skipped} already there`)
      },
      onSettled: invalidatePlaylists,
    }),
  removeFromPlaylist: () =>
    mutationOptions({
      mutationFn: ({ id, trackIds }: { id: PlaylistId; trackIds: TrackId[] }) =>
        unwrap(commands.removeFromPlaylist(id, trackIds)),
      onSettled: invalidatePlaylists,
    }),
  /** Reorders optimistically, so the dropped row does not jump back while the backend saves. */
  movePlaylistTrack: () =>
    mutationOptions({
      mutationFn: ({ id, trackId, to }: { id: PlaylistId; trackId: TrackId; to: number }) =>
        unwrap(commands.movePlaylistTrack(id, trackId, to)),
      onMutate: async ({ id, trackId, to }) => {
        const { queryKey } = queries.playlist(id)
        await queryClient.cancelQueries({ queryKey })
        queryClient.setQueryData(queryKey, (detail) => detail && reorder(detail, trackId, to))
      },
      onSettled: invalidatePlaylists,
    }),
}

/** Same move the pins make: take the item out of the pinned order, then insert it at `to` of the rest. */
function repin<const T extends { id: number; pin: number | null }>(list: T[], id: number, to: number) {
  const order = list
    .filter((item) => item.pin !== null && item.id !== id)
    .toSorted((a, b) => (a.pin ?? 0) - (b.pin ?? 0))
    .map((item) => item.id)
  order.splice(to, 0, id)
  return list.map((item) => (item.pin === null && item.id !== id ? item : { ...item, pin: order.indexOf(item.id) }))
}

/** Same move the playlist aggregate makes: take the track out, then insert it at `to` of the remaining order. */
function reorder(detail: PlaylistDetail, trackId: TrackId, to: number) {
  const moved = detail.tracks.find((track) => track.id === trackId)
  if (moved === undefined) return detail
  const tracks = detail.tracks.filter((track) => track.id !== trackId)
  tracks.splice(Math.min(to, tracks.length), 0, moved)
  return { ...detail, tracks }
}
