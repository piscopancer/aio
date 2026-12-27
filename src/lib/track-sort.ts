import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Album, DownloadView, PlaybackContext, Track } from '@/bindings'
import { downloadsIntoAlbum, libraryTagKey } from '@/lib/downloads'

/** Columns a song table can be sorted by. */
export const TRACK_SORT_KEYS = ['title', 'album', 'duration', 'fileCreatedAt'] as const
export type TrackSortKey = (typeof TRACK_SORT_KEYS)[number]

export type TrackSort<K extends TrackSortKey = TrackSortKey> = { key: K; direction: 'asc' | 'desc' }

/** The kind of page a song table sits on, each of which remembers its own sort. */
type PageKind = PlaybackContext['kind']
type TrackSorts = Partial<Record<PageKind, TrackSort>>

/** Sort of each kind of page, kept across restarts; a kind without one shows its page's own order. */
export const useTrackSorts = create<TrackSorts>()(
  persist<TrackSorts>(() => ({}), {
    name: 'aio-track-sort',
    merge: (saved, current) => {
      const restored = Object.assign({}, current, saved)
      const songs = restored.songs
      return songs !== undefined && String(songs.key) === 'modifiedAt'
        ? { ...restored, songs: { ...songs, key: 'fileCreatedAt' } }
        : restored
    },
  }),
)

/** Cycles a column from descending to ascending, then back to the table's own order. */
export function nextTrackSort<K extends TrackSortKey>(current: TrackSort<K> | undefined, key: K): TrackSort<K> | undefined {
  if (current?.key !== key) return { key, direction: 'desc' }
  if (current.direction === 'desc') return { key, direction: 'asc' }
  return undefined
}

export function cycleTrackSort(kind: PageKind, key: TrackSortKey) {
  useTrackSorts.setState((sorts) => ({ ...sorts, [kind]: nextTrackSort(sorts[kind], key) }))
}

/** Text order that ignores case and accents and puts "2" before "10". */
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

type TrackSortFields = Pick<Track, 'title' | 'album' | 'discNo' | 'trackNo' | 'fileCreatedAt'> & {
  durationMs: Track['durationMs'] | null
}

/** Ascending order of two tracks by each column; an album keeps its songs in disc and track order. */
const ascending = {
  title: (a: Pick<TrackSortFields, 'title'>, b: Pick<TrackSortFields, 'title'>) => collator.compare(a.title, b.title),
  album: (a, b) =>
    collator.compare(a.album ?? '', b.album ?? '') ||
    (a.discNo ?? 0) - (b.discNo ?? 0) ||
    (a.trackNo ?? 0) - (b.trackNo ?? 0),
  duration: (a: Pick<TrackSortFields, 'durationMs'>, b: Pick<TrackSortFields, 'durationMs'>) => (a.durationMs ?? 0) - (b.durationMs ?? 0),
} satisfies Record<Exclude<TrackSortKey, 'fileCreatedAt'>, (a: TrackSortFields, b: TrackSortFields) => number>

export type OnlinePlaylistSort = TrackSort<'title' | 'duration'>
export const useOnlinePlaylistSort = create<{ sort: OnlinePlaylistSort | undefined }>(() => ({ sort: undefined }))

export function cycleOnlinePlaylistSort(key: OnlinePlaylistSort['key']) {
  useOnlinePlaylistSort.setState(({ sort }) => ({ sort: nextTrackSort(sort, key) }))
}

export function sortPlaylistSongs<T extends Pick<TrackSortFields, 'title' | 'durationMs'>>(songs: T[], sort?: OnlinePlaylistSort) {
  if (!sort) return songs
  const compare = ascending[sort.key]
  const sign = sort.direction === 'asc' ? 1 : -1
  return songs.toSorted((a, b) => sign * compare(a, b))
}

/** The tracks in `sort`'s order, or as given when there is no sort; ties keep the page's own order. */
export function sortTracks<const T extends TrackSortFields>(tracks: T[], sort: TrackSort | undefined) {
  if (sort === undefined) return tracks
  const { key } = sort
  const sign = sort.direction === 'asc' ? 1 : -1
  if (key === 'fileCreatedAt') {
    return tracks.toSorted((a, b) => {
      if (a.fileCreatedAt === null) return b.fileCreatedAt === null ? 0 : 1
      if (b.fileCreatedAt === null) return -1
      return sign * (a.fileCreatedAt - b.fileCreatedAt)
    })
  }
  return tracks.toSorted((a, b) => sign * ascending[key](a, b))
}

type ArtistDownload = TrackSortFields & Pick<DownloadView, 'artists' | 'albumArtists' | 'year'>

const compareText = (a: Track['title'], b: Track['title']) => (a === b ? 0 : a < b ? -1 : 1)

/** The library's default order on artist pages, including downloads whose tracks have yet to be indexed. */
export function artistTrackOrder(albums: readonly Album[]) {
  const albumYears = new Map(albums.map(({ id, year }) => [id, year]))
  const orderOf = (track: Track | ArtistDownload) => {
    const mainCredit = track.artists[0]
    const artist = typeof mainCredit === 'string' ? mainCredit : mainCredit?.name
    const year =
      'albumId' in track
        ? track.albumId === null
          ? null
          : albumYears.get(track.albumId)
        : track.album === null
          ? null
          : (albums.find((album) => downloadsIntoAlbum(track, album))?.year ?? track.year)
    return {
      artist: artist === undefined ? null : libraryTagKey(artist),
      year: year ?? 0,
      album: libraryTagKey(track.album ?? ''),
      disc: track.discNo ?? 0,
      position: track.trackNo ?? 0,
      title: track.title,
    }
  }
  type Order = ReturnType<typeof orderOf>
  const compare = (a: Order, b: Order) =>
    Number(a.artist === null) - Number(b.artist === null) ||
    compareText(a.artist ?? '', b.artist ?? '') ||
    a.year - b.year ||
    compareText(a.album, b.album) ||
    a.disc - b.disc ||
    a.position - b.position ||
    compareText(a.title, b.title)

  return { orderOf, compare }
}
