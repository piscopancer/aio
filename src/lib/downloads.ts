import type { DownloadRequest, FoundSong } from '@/bindings'

/** A quick download uses the search result's tags and the original quality. */
export function foundDownloadRequest(
  song: FoundSong,
  folder: DownloadRequest['folder'] = null,
  playlistIds: DownloadRequest['playlistIds'] = [],
): DownloadRequest {
  return {
    videoUrl: song.videoUrl,
    cover: song.cover && { kind: 'web', url: song.cover.full },
    title: song.title,
    artists: song.artists,
    album: song.album,
    year: null,
    quality: 'original',
    folder,
    playlistIds,
  }
}
