import type { SongLink } from '../src/bindings'

type SongDetails = Pick<SongLink, 'title' | 'artists'>

function isSongDetails(value: unknown): value is SongDetails {
  return (
    typeof value === 'object' &&
    value !== null &&
    'title' in value &&
    typeof value.title === 'string' &&
    value.title.trim() !== '' &&
    'artists' in value &&
    Array.isArray(value.artists) &&
    value.artists.every((artist: unknown) => typeof artist === 'string') &&
    value.artists.some((artist: string) => artist.trim() !== '')
  )
}

function decodeSong(payload: string) {
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(payload)) return undefined

  try {
    const bytes = Uint8Array.from(atob(payload.replaceAll('-', '+').replaceAll('_', '/')), (byte) => byte.charCodeAt(0))
    const song: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    return isSongDetails(song) ? song : undefined
  } catch {
    return undefined
  }
}

function openSongFromLink() {
  const payload = location.hash.slice(1)
  const song = decodeSong(payload)
  if (song === undefined) return

  const info = document.querySelector<HTMLElement>('[data-song-info]')
  const title = document.querySelector('[data-song-title]')
  const artists = document.querySelector('[data-song-artists]')
  const openAction = document.querySelector<HTMLElement>('[data-open-action]')
  const openLink = document.querySelector<HTMLAnchorElement>('[data-open-link]')
  if (info === null || title === null || artists === null || openAction === null || openLink === null) return

  title.textContent = song.title
  artists.textContent = song.artists.filter((artist) => artist.trim() !== '').join(', ')
  info.hidden = false

  const url = `aio://listen#${payload}`
  openLink.href = url
  openAction.hidden = false
  location.href = url
}

openSongFromLink()
