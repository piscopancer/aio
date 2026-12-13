import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { DownloadView, FoundSong, Track } from '@/bindings'
import { queries } from '@/lib/query'
import { MAX_NAME_TYPOS, searchNameKey, similarNameKeys } from '@/lib/search'

type SongMetadata = Pick<FoundSong, 'title' | 'artists' | 'durationMs'>
type SongSource = Pick<FoundSong, 'videoUrl'> & SongMetadata

const noTracks: readonly Track[] = []
const uploadNote = /\([^()]*\)|\[[^\[\]]*\]|\s[-–—]\s[^()[\]\-–—]+$/gu
const uploadNoteDelimiters = /^(?:\(|\[|\s[-–—]\s)|[)\]]$/gu
const uploadWords = /^(?:(?:official|music|video|audio|lyrics?|visuali[sz]er|hd|hq|4k|mv)\s*)+$/iu
const versionWords = /\b(?:live|remix|acoustic|demo|instrumental|remaster(?:ed)?|radio edit|extended|alternate|version|cover|karaoke|sped up|slowed)\b|\p{N}+/giu
const editionSuffix = /(?:\(([^()]*)\)|\[([^\[\]]*)\]|\s[-–—]\s+([^()[\]]+))$/u
const remasterLabel = /^(?:(?:\d{4}|digital)\s+)*remaster(?:ed)?(?:\s+(?:\d{4}|version))*$/iu
const DURATION_TOLERANCE_MS = 5_000
const equalNameKeys: typeof similarNameKeys = (left, right) => left === right

function songTitle(title: SongMetadata['title']) {
  const cleaned = title
    .replace(uploadNote, (note) =>
      uploadWords.test(note.replace(uploadNoteDelimiters, '').replace(/[^a-z0-9]+/gi, ' ').trim()) ? '' : note,
    )
    .trimEnd()
  const suffix = cleaned.match(editionSuffix)
  const label = (suffix?.[1] ?? suffix?.[2] ?? suffix?.[3] ?? '').trim()
  const remaster = suffix !== null && remasterLabel.test(label) ? searchNameKey(label) : ''
  const base = remaster === '' ? cleaned : cleaned.slice(0, suffix?.index)
  return {
    name: searchNameKey(base),
    version: (base.toLowerCase().match(versionWords) ?? []).join(' '),
    remaster,
  }
}

function durationMatches(a: SongMetadata['durationMs'], b: Track['durationMs'], differentRemaster: boolean) {
  if (a === null || a <= 0 || b <= 0) return !differentRemaster
  const tolerance = differentRemaster ? DURATION_TOLERANCE_MS : Math.max(DURATION_TOLERANCE_MS, Math.max(a, b) * 0.05)
  return Math.abs(a - b) <= tolerance
}

const completedSources = (downloads: DownloadView[]) =>
  downloads.flatMap(({ videoUrl, stage }) => (stage.kind === 'done' ? [{ videoUrl, trackId: stage.trackId }] : []))

function candidateOf(track: Track, title: ReturnType<typeof songTitle>, order: number) {
  return { track, title, order, artists: track.artists.map(({ name }) => searchNameKey(name)) }
}

function indexTracks(tracks: readonly Track[]) {
  type Title = ReturnType<typeof songTitle>
  type Candidate = ReturnType<typeof candidateOf>
  type ByLength = Map<Title['name']['length'], Candidate[]>
  const byVersion = new Map<Title['version'], ByLength>()
  const byId = new Map<Track['id'], Candidate>()
  for (const [order, track] of tracks.entries()) {
    if (track.presence !== 'present') continue
    const candidate = candidateOf(track, songTitle(track.title), order)
    byId.set(track.id, candidate)
    const { name, version } = candidate.title
    if (name === '') continue
    const byLength: ByLength = byVersion.get(version) ?? new Map()
    const bucket = byLength.get(name.length) ?? []
    bucket.push(candidate)
    byLength.set(name.length, bucket)
    byVersion.set(version, byLength)
  }
  return { byVersion, byId }
}

const trackIndexes = new WeakMap<readonly Track[], ReturnType<typeof indexTracks>>()

function trackIndex(tracks: readonly Track[]) {
  const cached = trackIndexes.get(tracks)
  if (cached !== undefined) return cached
  const index = indexTracks(tracks)
  trackIndexes.set(tracks, index)
  return index
}

function metadataMatches(song: SongMetadata, indexed: ReturnType<typeof trackIndex>, excluded?: ReadonlySet<Track['id']>) {
  const { name, version, remaster } = songTitle(song.title)
  const byLength = indexed.byVersion.get(version)
  const artists = song.artists.map(searchNameKey).filter(Boolean)
  if (byLength === undefined || name === '' || artists.length === 0) return []

  const matches: ReturnType<typeof candidateOf>[] = []
  for (let length = Math.max(1, name.length - MAX_NAME_TYPOS); length <= name.length + MAX_NAME_TYPOS; length++) {
    for (const candidate of byLength.get(length) ?? []) {
      if (excluded?.has(candidate.track.id)) continue
      const differentRemaster = remaster !== candidate.title.remaster
      const sameName = differentRemaster ? equalNameKeys : similarNameKeys
      if (
        durationMatches(song.durationMs, candidate.track.durationMs, differentRemaster) &&
        sameName(candidate.title.name, name) &&
        artists.some((artist) => candidate.artists.some((credit) => sameName(artist, credit)))
      ) {
        matches.push(candidate)
      }
    }
  }
  return matches.sort((a, b) => a.order - b.order)
}

export function firstLibrarySongMatch(song: SongMetadata, tracks: readonly Track[]) {
  return metadataMatches(song, trackIndex(tracks))[0]?.track
}

function indexCompletedSources(completed: ReturnType<typeof completedSources> | undefined) {
  const byUrl = new Map<DownloadView['videoUrl'], Set<Track['id']>>()
  for (const { videoUrl, trackId } of completed ?? []) {
    const ids = byUrl.get(videoUrl) ?? new Set<Track['id']>()
    ids.add(trackId)
    byUrl.set(videoUrl, ids)
  }
  return byUrl
}

export function useLibrarySongMatches(enabled = true) {
  const { data: tracks = noTracks } = useQuery({ ...queries.tracks(), enabled })
  const { data: completed } = useQuery({ ...queries.downloads(), enabled, select: completedSources })

  return useMemo(
    () => {
      if (!enabled) return () => noTracks
      const indexed = trackIndex(tracks)
      const completedByUrl = indexCompletedSources(completed)
      const cachedMatches = new WeakMap<SongSource, readonly Track[]>()
      const match = (song: SongSource) => {
        const exact = completedByUrl.get(song.videoUrl)
        const downloaded = [...(exact ?? [])]
          .flatMap((id) => indexed.byId.get(id) ?? [])
          .sort((a, b) => a.order - b.order)
        const matches = metadataMatches(song, indexed, exact)
        return downloaded.length + matches.length === 0
          ? noTracks
          : downloaded.concat(matches).map(({ track }) => track)
      }
      return (song: SongSource) => {
        const cached = cachedMatches.get(song)
        if (cached !== undefined) return cached
        const matches = match(song)
        cachedMatches.set(song, matches)
        return matches
      }
    },
    [completed, enabled, tracks],
  )
}
