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

function songTitle(title: SongMetadata['title']) {
  const cleaned = title.replace(uploadNote, (note) =>
    uploadWords.test(note.replace(uploadNoteDelimiters, '').replace(/[^a-z0-9]+/gi, ' ').trim()) ? '' : note,
  )
  return {
    name: searchNameKey(cleaned),
    version: (cleaned.toLowerCase().match(versionWords) ?? []).join(' '),
  }
}

function durationMatches(a: SongMetadata['durationMs'], b: Track['durationMs']) {
  if (a === null || a <= 0 || b <= 0) return true
  return Math.abs(a - b) <= Math.max(5_000, Math.max(a, b) * 0.05)
}

const completedSources = (downloads: DownloadView[]) =>
  downloads.flatMap(({ videoUrl, stage }) => (stage.kind === 'done' ? [{ videoUrl, trackId: stage.trackId }] : []))

function indexTracks(tracks: readonly Track[]) {
  type Title = ReturnType<typeof songTitle>
  type ByLength = Map<Title['name']['length'], ReturnType<typeof candidate>[]>
  const index = new Map<Title['version'], ByLength>()
  function candidate(track: Track, title: Title['name'], order: number) {
    return { track, title, order, artists: track.artists.map(({ name }) => searchNameKey(name)) }
  }
  for (const [order, track] of tracks.entries()) {
    if (track.presence !== 'present') continue
    const { name, version } = songTitle(track.title)
    if (name === '') continue
    const byLength: ByLength = index.get(version) ?? new Map()
    const bucket = byLength.get(name.length) ?? []
    bucket.push(candidate(track, name, order))
    byLength.set(name.length, bucket)
    index.set(version, byLength)
  }
  return index
}

const trackIndexes = new WeakMap<readonly Track[], ReturnType<typeof indexTracks>>()

function trackIndex(tracks: readonly Track[]) {
  const cached = trackIndexes.get(tracks)
  if (cached !== undefined) return cached
  const index = indexTracks(tracks)
  trackIndexes.set(tracks, index)
  return index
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
        const { name, version } = songTitle(song.title)
        const byLength = indexed.get(version)
        const artists = song.artists.map(searchNameKey).filter(Boolean)
        if (byLength === undefined || name === '' || artists.length === 0) return noTracks

        const exact = completedByUrl.get(song.videoUrl)
        const matches = []
        for (let length = Math.max(1, name.length - MAX_NAME_TYPOS); length <= name.length + MAX_NAME_TYPOS; length++) {
          for (const candidate of byLength.get(length) ?? []) {
            if (
              durationMatches(song.durationMs, candidate.track.durationMs) &&
              similarNameKeys(candidate.title, name) &&
              artists.some((artist) => candidate.artists.some((credit) => similarNameKeys(artist, credit)))
            ) {
              matches.push({
                track: candidate.track,
                order: candidate.order,
                preferred: exact?.has(candidate.track.id) === true,
              })
            }
          }
        }
        return matches
          .sort((a, b) => Number(b.preferred) - Number(a.preferred) || a.order - b.order)
          .map(({ track }) => track)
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
