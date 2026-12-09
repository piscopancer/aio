import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { DownloadView, FoundSong, Track } from '@/bindings'
import { queries } from '@/lib/query'
import { searchNameKey, similarNameKeys } from '@/lib/search'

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

export function useLibrarySongMatches(enabled = true) {
  const { data: tracks = noTracks } = useQuery({ ...queries.tracks(), enabled })
  const { data: completed } = useQuery({ ...queries.downloads(), enabled, select: completedSources })
  const indexed = useMemo(
    () =>
      tracks.filter((track) => track.presence === 'present').map((track) => ({
        track,
        title: songTitle(track.title),
        artists: track.artists.map(({ name }) => searchNameKey(name)),
      })),
    [tracks],
  )

  return useMemo(
    () => (song: SongSource) => {
      const title = songTitle(song.title)
      const artists = song.artists.map(searchNameKey)
      const exact = new Set(completed?.filter(({ videoUrl }) => videoUrl === song.videoUrl).map(({ trackId }) => trackId))
      const preferred: Track[] = []
      const inferred: Track[] = []
      for (const candidate of indexed) {
        if (
          candidate.title.version !== title.version ||
          !durationMatches(song.durationMs, candidate.track.durationMs) ||
          !similarNameKeys(candidate.title.name, title.name) ||
          !artists.some((artist) => candidate.artists.some((credit) => similarNameKeys(artist, credit)))
        ) {
          continue
        }
        const matches = exact.has(candidate.track.id) ? preferred : inferred
        matches.push(candidate.track)
      }
      return [...preferred, ...inferred]
    },
    [completed, indexed],
  )
}
