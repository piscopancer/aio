import { useCallback } from 'react'
import type { DownloadRequest, FoundPlaylist, FoundSong, PlaylistId } from '@/bindings'
import { createDialogHistory } from '@/lib/dialog-history'

/** Where the dialog was opened from: the playlist it pre-checks, or the folder it saves into. */
export type DownloadOrigin = { playlistId: PlaylistId } | { folder: string } | { defaultFolder: true }

/** The folder a download from `origin` saves into, null for the one in the settings. */
export const originFolder = (origin: DownloadOrigin) => ('folder' in origin ? origin.folder : null)

/** The playlists a download from `origin` goes into. */
export const originPlaylists = (origin: DownloadOrigin) => ('playlistId' in origin ? [origin.playlistId] : [])

export type DownloadInput = {
  text: string
  target: string | null
  picked: FoundSong | null
  pickedPlaylist: FoundPlaylist | null
  searchTab: string
  profileQuery: string
  draft: DownloadRequest | null
}

export type DownloadOpening = { query: string; song?: FoundSong } | { link: string }

type DownloadSession = { origin: DownloadOrigin; input: DownloadInput; triggerId?: string | undefined }
type OpenDownload = (
  search?: DownloadOpening,
  trigger?: { id: string; origin: DownloadOrigin },
  newEntry?: boolean,
) => void

export const DEFAULT_DOWNLOAD_SEARCH_TAB = 'songs'
export const downloadHistory = createDialogHistory<DownloadSession>('download')

export const emptyDownloadSelection = { picked: null, pickedPlaylist: null, profileQuery: '', draft: null } as const

function initialInput(search: DownloadOpening | undefined): DownloadInput {
  const link = search !== undefined && 'link' in search ? search.link : null
  const query = search !== undefined && 'query' in search ? search : undefined
  return {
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
          return search === undefined ? previous : { ...previous, input: initialInput(search) }
        }
        const reuseInput = search === undefined || trigger !== undefined
        return {
          origin: trigger?.origin ?? { defaultFolder: true },
          input: reuseInput && previous !== undefined ? previous.input : initialInput(search),
          triggerId: trigger?.id,
        }
      }, trigger?.id, newEntry),
    [open],
  )
}
