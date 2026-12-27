import { useOpenDownloadDialog } from '@/lib/download-dialog-history'
import { type NavigateOptions, linkOptions, useNavigate } from '@tanstack/react-router'
import { create } from 'zustand'
import type { Folder, OnlineSong, PlaybackContext, Track, TrackId } from '@/bindings'
import { contextKey, currentItem, songsContext, usePlayer } from '@/lib/player'

/** The page of the library a playback context is started from. */
export function contextLink(context: PlaybackContext) {
  switch (context.kind) {
    case 'songs':
      return linkOptions({ to: '/songs' })
    case 'album':
      return linkOptions({ to: '/albums/$albumId', params: { albumId: context.id } })
    case 'artist':
      return linkOptions({ to: '/artists/$artistId', params: { artistId: context.id } })
    case 'genre':
      return linkOptions({ to: '/genres/$genreName', params: { genreName: context.name } })
    case 'playlist':
      return linkOptions({ to: '/playlists/$playlistId', params: { playlistId: context.id } })
    case 'folder':
      return linkOptions({ to: '/folders/$folderId', params: { folderId: context.id } })
    case 'recent':
    case 'added':
      return linkOptions({ to: '/' })
    default:
      return context satisfies never
  }
}

/** A song's album, or its visible library folder when it has no album. */
export function trackLocationContext(track: Track, folders: readonly Folder[]): PlaybackContext {
  if (track.albumId !== null) return { kind: 'album', id: track.albumId }

  const windows = /^[a-z]:/i.test(track.path) || track.path.startsWith('\\\\')
  const normalize = (path: string) =>
    (windows ? path.replaceAll('\\', '/').toLowerCase() : path).replace(/\/+$/, '')
  const path = normalize(track.path)
  const folder = folders.find((entry) => !entry.hidden && path.startsWith(`${normalize(entry.path)}/`))
  return folder ? { kind: 'folder', id: folder.id } : songsContext
}

/** A song waiting to be shown by the song table of the context it plays from, keyed by `contextKey`; the table
 * selects it, centres it and clears the request. */
export const useLocateRequest = create<{ request: { key: string; trackId: TrackId } | null }>(() => ({
  request: null,
}))

/** Opens a track table and asks it to select and centre the song. */
export function useLocateTrack() {
  const navigate = useNavigate()
  return (context: PlaybackContext, trackId: TrackId, options?: Pick<NavigateOptions, 'replace'>) => {
    useLocateRequest.setState({ request: { key: contextKey(context), trackId } })
    void navigate({ ...contextLink(context), ...options })
  }
}

/** Opens the page the playing song was started from, where its table selects the song and centres it in the list. */
export function useLocatePlaying(onJumpOnline?: (song: OnlineSong) => void) {
  const locate = useLocateTrack()
  const download = useOpenDownloadDialog()
  return () => {
    const state = usePlayer.getState()
    const track = currentItem(state)?.track
    if (track === undefined) return
    if (track.online) return onJumpOnline ? onJumpOnline(track.online) : download({ online: track.online })
    // songs added to the queue while nothing played have no view of their own; the library is theirs
    const context = state.context ?? songsContext
    locate(context, track.id)
  }
}
