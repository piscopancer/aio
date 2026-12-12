import { convertFileSrc } from '@tauri-apps/api/core'
import { millisecondsInSecond, secondsInHour, secondsInMinute } from 'date-fns/constants'
import type { Album, CoverSource, FoundSong, ReleaseType } from '@/bindings'

export const MS_PER_SECOND = millisecondsInSecond

function durationParts(ms: number) {
  const total = Math.floor(ms / MS_PER_SECOND)
  return {
    hours: Math.floor(total / secondsInHour),
    minutes: Math.floor((total % secondsInHour) / secondsInMinute),
    seconds: total % secondsInMinute,
  }
}

/** Clock form of a track length or position, `3:07` or `1:02:45`. */
export function formatClock(ms: number) {
  const { hours, minutes, seconds } = durationParts(ms)
  const paddedSeconds = String(seconds).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${paddedSeconds}` : `${minutes}:${paddedSeconds}`
}

/** Total playback time in milliseconds, or null if the list is empty or a duration is unknown. */
export function trackListDuration(tracks: readonly Pick<FoundSong, 'durationMs'>[]) {
  if (tracks.length === 0) return null
  return tracks.reduce<number | null>(
    (total, { durationMs }) => total === null || durationMs === null ? null : total + durationMs,
    0,
  )
}

/** Spoken form of a collection length, `1 hr 12 min` or `42 min 5 sec`. */
export function formatLength(ms: number) {
  const { hours, minutes, seconds } = durationParts(ms)
  return hours > 0 ? `${hours} hr ${minutes} min` : `${minutes} min ${seconds} sec`
}

/** `1 song`, `12 songs`. */
export function plural(count: number, noun: string) {
  return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`
}

/** Webview URL of a cover image the backend extracted to disk. */
export function coverSrc(cover: string | null) {
  return cover === null ? undefined : convertFileSrc(cover)
}

export function webCoverSource(url: string | null | undefined): CoverSource | null {
  return url == null ? null : { kind: 'web', url }
}

/** File size in the unit that keeps it short, e.g. "3.9 MB". */
export function formatBytes(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB'] as const
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(Math.max(bytes, 1)) / Math.log(1000)))
  const value = bytes / 1000 ** exponent
  return `${value.toFixed(value < 10 && exponent > 0 ? 1 : 0)} ${units[exponent]}`
}

/** How the app names each kind of release. */
export const RELEASE_TYPE_LABELS = {
  album: 'Album',
  single: 'Single',
  ep: 'EP',
} as const satisfies Record<ReleaseType, string>

/** The kind of the album in words; an album whose files do not say counts as an album. */
export const releaseLabel = (album: Pick<Album, 'releaseType'>) => RELEASE_TYPE_LABELS[album.releaseType ?? 'album']

/** The credited artists of a song in one line, the way the file's plain artist tag writes them. */
export function credit(artists: readonly { name: string }[]) {
  return artists.map((artist) => artist.name).join(', ')
}

export function albumCreditAndYear({ artists, year }: Pick<Album, 'artists' | 'year'>) {
  return [credit(artists), year].filter((part) => part !== null && part !== '').join(' • ')
}
