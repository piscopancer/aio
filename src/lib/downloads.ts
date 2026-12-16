import { type UseMutationOptions, useIsMutating, useMutation } from '@tanstack/react-query'
import type { Album, Artist, DownloadRequest, DownloadStage, DownloadView, FoundSong, Service } from '@/bindings'
import { formatBytes, webCoverSource } from '@/lib/format'

export type SearchSource = Exclude<Service, 'youtube' | 'spotify' | 'muzofond'>

/** Includes starts for the same source initiated by any download control. */
export function useDownloadStart<TData, TError, TRequest>(
  options: UseMutationOptions<TData, TError, TRequest> & Required<Pick<UseMutationOptions, 'mutationKey'>>,
) {
  const { mutate: start } = useMutation(options)
  const starting = useIsMutating({ mutationKey: options.mutationKey }) > 0
  return { start, starting }
}

/** A stage a download can still leave on its own. */
export type ActiveDownloadStage = Exclude<DownloadStage, { kind: 'done' | 'failed' }>

export function isActiveDownload(stage: DownloadStage): stage is ActiveDownloadStage {
  return stage.kind !== 'done' && stage.kind !== 'failed'
}

/** The label and fill for an active song download in a result, task or library row. */
export function songDownloadProgress(stage: ActiveDownloadStage) {
  switch (stage.kind) {
    case 'queued':
      return { label: 'Waiting to start', percent: 0 }
    case 'downloading': {
      const { percent, totalBytes } = stage
      return { label: totalBytes === null ? `${percent}%` : `${percent}% / ${formatBytes(totalBytes)}`, percent }
    }
    case 'converting':
      return { label: 'Converting', percent: 100 }
    case 'tagging':
      return { label: 'Writing tags', percent: 100 }
    default:
      return stage satisfies never
  }
}

/** SQLite's NOCASE collation folds ASCII letters in album titles and artist names. */
export const libraryTagKey = (name: DownloadView['title']) => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase())

export function downloadsIntoAlbum(download: Pick<DownloadView, 'album' | 'albumArtists'>, album: Album) {
  return (
    download.album !== null &&
    libraryTagKey(download.album) === libraryTagKey(album.title) &&
    download.albumArtists.length === album.artists.length &&
    album.artists.every(({ name }, index) => {
      const owner = download.albumArtists[index]
      return owner !== undefined && libraryTagKey(owner) === libraryTagKey(name)
    })
  )
}

export function downloadCreditsArtist(download: DownloadView, artist: Artist) {
  const name = libraryTagKey(artist.name)
  return download.artists.some((credit) => libraryTagKey(credit) === name)
}

/** A quick download uses the search result's tags and the original audio. */
export function foundDownloadRequest(
  song: FoundSong,
  folder: DownloadRequest['folder'] = null,
  playlistIds: DownloadRequest['playlistIds'] = [],
): DownloadRequest {
  return {
    videoUrl: song.videoUrl,
    cover: webCoverSource(song.cover?.full),
    title: song.title,
    artists: song.artists,
    album: song.album,
    durationMs: song.durationMs,
    year: null,
    folder,
    playlistIds,
  }
}
