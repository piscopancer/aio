import { useCallback } from 'react'
import type { Album, Artist, DownloadRequest, FoundPlaylist, FoundSong, OnlineSong, PlaylistId } from '@/bindings'
import type { SearchSource } from '@/lib/downloads'
import { createDialogHistory } from '@/lib/dialog-history'

/** The page that opened Download more, also used to locate the pending song. */
export type DownloadOrigin =
  | { playlistId: PlaylistId }
  | { folder: string }
  | { album: Album }
  | { artist: Artist }
  | { defaultFolder: true }

/** The folder a download from `origin` saves into, null for the one in the settings. */
export const originFolder = (origin: DownloadOrigin) => ('folder' in origin ? origin.folder : null)

/** The playlists a download from `origin` goes into. */
export const originPlaylists = (origin: DownloadOrigin) => ('playlistId' in origin ? [origin.playlistId] : [])

export type DownloadInput = {
  source: SearchSource
  selected: FoundSong | null
  locate: Pick<FoundSong, 'videoUrl'> | null
  text: string
  target: string | null
  picked: FoundSong | null
  pickedPlaylist: FoundPlaylist | null
  searchTab: string
  profileQuery: string
  draft: DownloadRequest | null
}

export type DownloadOpening = { online: OnlineSong } | { query: string; song?: FoundSong } | { link: string }

type DownloadSession = { origin: DownloadOrigin; input: DownloadInput; triggerId?: string | undefined }
type OpenDownload = (
  search?: DownloadOpening,
  trigger?: { id: string; origin: DownloadOrigin },
  newEntry?: boolean,
) => void

export const DEFAULT_DOWNLOAD_SEARCH_TAB = 'songs'
export const downloadHistory = createDialogHistory<DownloadSession>('download')

export const emptyDownloadSelection = { picked: null, pickedPlaylist: null, profileQuery: '', draft: null } as const

export function initialDownloadInput(search: DownloadOpening | undefined): DownloadInput {
  const link = search !== undefined && 'link' in search ? search.link : null
  const query = search !== undefined && 'query' in search ? search : undefined
  const online = search && 'online' in search ? search.online : undefined
  if (online) {
    const { source } = online
    return {
      ...emptyDownloadSelection,
      selected: null,
      locate: { videoUrl: online.song.videoUrl },
      source: source === 'youtube' || source === 'spotify' || source === 'muzofond' ? 'youtubeMusic' : source,
      text: online.query,
      target: online.target,
      pickedPlaylist: online.playlist,
      searchTab: online.tab,
    }
  }
  return {
    source: 'youtubeMusic',
    selected: null,
    locate: null,
    ...emptyDownloadSelection,
    text: link ?? query?.query ?? '',
    target: link,
    picked: query?.song ?? null,
    searchTab: DEFAULT_DOWNLOAD_SEARCH_TAB,
  }
}

export function useOpenDownloadDialog() {
  const open = downloadHistory.useOpen()
  return useCallback<OpenDownload>(
    (search, trigger, newEntry) =>
      open((previous, active) => {
        if (active && previous !== undefined) {
          return search === undefined ? previous : { ...previous, input: initialDownloadInput(search) }
        }
        const reuseInput = search === undefined || trigger !== undefined
        return {
          origin: trigger?.origin ?? { defaultFolder: true },
          input: reuseInput && previous !== undefined ? previous.input : initialDownloadInput(search),
          triggerId: trigger?.id,
        }
      }, trigger?.id, newEntry),
    [open],
  )
}
