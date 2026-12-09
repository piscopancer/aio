import type { Album, Artist, DownloadRequest, DownloadView, FoundSong } from '@/bindings'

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
    durationMs: song.durationMs,
    year: null,
    quality: 'original',
    folder,
    playlistIds,
  }
}
