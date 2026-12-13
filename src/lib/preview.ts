import { convertFileSrc } from '@tauri-apps/api/core'
import { useEffect } from 'react'
import { create } from 'zustand'
import type { FoundSong, Track } from '@/bindings'
import { reportError } from '@/lib/errors'
import { commands, unwrap } from '@/lib/ipc'
import { usePlayer } from '@/lib/player'
import { queries, queryClient } from '@/lib/query'

/** Playback state of a song being previewed. */
export type PreviewStatus = 'loading' | 'playing' | 'paused'
type OnlinePreviewSource = 'dialog' | 'search'
type LocalPreviewSource = 'chapters' | 'playlist-picker'
type PreviewSelection =
  | { source: OnlinePreviewSource; song: FoundSong }
  | { source: LocalPreviewSource; trackId: Track['id'] }
type PreviewSource = PreviewSelection['source']

/** The current preview and its position. */
const idle: {
  selection: PreviewSelection | null
  status: PreviewStatus
  positionMs: number
  durationMs: number
} = { selection: null, status: 'paused', positionMs: 0, durationMs: 0 }

export const usePreview = create<typeof idle>()(() => idle)

let handoff = Promise.resolve(true)
let mainPause: typeof handoff | undefined
let chapterSession: symbol | undefined

/** Volume of the main player as the audio element takes it, from 0 to 1. */
const mainVolume = () => {
  const { volume, muted } = usePlayer.getState()
  return muted ? 0 : volume / 100
}

/** The one audio element previews play through, made on first use. */
let element: HTMLAudioElement | null = null

function audio() {
  if (element !== null) return element
  const made = new Audio()
  made.addEventListener('timeupdate', () => {
    if (made.hasAttribute('src')) usePreview.setState({ positionMs: made.currentTime * 1000 })
  })
  made.addEventListener('durationchange', () => {
    if (Number.isFinite(made.duration)) usePreview.setState({ durationMs: made.duration * 1000 })
  })
  made.addEventListener('playing', () => {
    if (!made.paused && mainPause !== undefined && usePreview.getState().status === 'loading') {
      usePreview.setState({ status: 'playing' })
    }
  })
  // the finished song stays in the dialog's player, to be played again from its start
  made.addEventListener('ended', () => pausePreview())
  made.addEventListener('error', () => {
    const selection = usePreview.getState().selection
    if (made.error === null || selection === null || !('trackId' in selection)) return
    failPreview(selection.source, new Error(made.error.message || 'The song could not be played.'))
  })
  element = made
  return made
}

/** Serializes ownership changes when the preview is closed, restarted or replaced while a command is still pending. */
function setPreviewActive(active: boolean, resume: boolean) {
  const changed = handoff.then(() => unwrap(commands.setPlaybackPreview(active, resume)))
  handoff = changed.catch(() => false)
  return changed
}

function pauseMain() {
  return (mainPause ??= setPreviewActive(true, false))
}

function relinquishMain(resume: boolean) {
  if (mainPause === undefined) return
  mainPause = undefined
  return setPreviewActive(false, resume)
}

function releaseMain(resume: boolean) {
  if (chapterSession === undefined) void relinquishMain(resume)?.catch(reportError)
}

let previewRequest = 0
let playAttempt = 0

async function playWhenMainIsSilent(
  request: typeof previewRequest,
  source: PreviewSource,
  retryStartup = false,
) {
  const paused = pauseMain()
  const attempt = ++playAttempt
  const isCurrentAttempt = () => request === previewRequest && attempt === playAttempt && paused === mainPause
  try {
    const applied = await paused
    if (!isCurrentAttempt() || usePreview.getState().status !== 'loading') return
    if (!applied) {
      stopPreview(source)
      return
    }

    const sound = audio()
    try {
      await sound.play()
    } catch (error) {
      if (!isCurrentAttempt()) return
      if (
        !retryStartup ||
        usePreview.getState().status !== 'loading' ||
        (error instanceof DOMException && error.name === 'NotAllowedError')
      ) {
        throw error
      }

      sound.load()
      await sound.play()
    }
  } catch (error) {
    if (isCurrentAttempt()) failPreview(source, error)
  }
}

function failPreview(source: PreviewSource, error: unknown) {
  stopPreview(source)
  if (source === 'chapters' || source === 'playlist-picker') reportError(error)
}

function isSamePreview(current: PreviewSelection | null, next: PreviewSelection) {
  if (current === null) return false
  if ('trackId' in current) {
    return 'trackId' in next && current.source === next.source && current.trackId === next.trackId
  }
  return 'song' in next && current.source === next.source && current.song.videoUrl === next.song.videoUrl
}

async function playSelection(selection: PreviewSelection, resolveUrl: () => Promise<string>, positionMs = 0) {
  const { source } = selection
  const sound = audio()
  sound.volume = mainVolume()
  const current = usePreview.getState()
  if (isSamePreview(current.selection, selection)) {
    if (current.status === 'paused') {
      usePreview.setState({ status: 'loading' })
      const request = previewRequest
      const paused = pauseMain()
      const start = sound.hasAttribute('src') ? playWhenMainIsSilent(request, source) : paused
      await start.catch((error: unknown) => {
        if (request === previewRequest && paused === mainPause) failPreview(source, error)
      })
    }
    return
  }
  const request = ++previewRequest
  sound.pause()
  sound.removeAttribute('src')
  sound.load()
  usePreview.setState({ ...idle, selection, positionMs, status: 'loading' })
  const paused = pauseMain()
  try {
    const [url] = await Promise.all([resolveUrl(), paused])
    // another preview started or the preview closed while the address was resolved
    if (request !== previewRequest) return
    sound.src = url
    if (source === 'chapters') sound.currentTime = usePreview.getState().positionMs / 1000
    // the main player started by hand meanwhile, so the preview waits paused
    if (usePreview.getState().status === 'loading') {
      await playWhenMainIsSilent(request, source, source === 'dialog')
    }
  } catch (error) {
    if (request === previewRequest) failPreview(source, error)
  }
}

/** Plays a found song, resuming where it paused when it is already loaded. */
export function playPreview(song: FoundSong, source: OnlinePreviewSource = 'dialog') {
  if (chapterSession !== undefined) return Promise.resolve()
  return playSelection({ source, song }, () => queryClient.fetchQuery(queries.downloadStream(song.videoUrl)))
}

function playLocalPreview(source: LocalPreviewSource, trackId: Track['id'], positionMs?: Track['durationMs']) {
  return playSelection(
    { source, trackId },
    async () => convertFileSrc(await unwrap(commands.chapterPreviewFile(trackId))),
    positionMs,
  )
}

export function playChapterPreview(trackId: Track['id'], positionMs: Track['durationMs']) {
  return playLocalPreview('chapters', trackId, positionMs)
}

export function playPlaylistSongPreview(trackId: Track['id']) {
  if (chapterSession !== undefined) return Promise.resolve()
  return playLocalPreview('playlist-picker', trackId)
}

/** Holds the main player paused for the lifetime of the chapter editor, including preview pauses and file writes. */
export function beginChapterPreview(trackId: Track['id']) {
  const session = Symbol()
  chapterSession = session
  const { selection } = usePreview.getState()
  if (selection !== null) stopPreview(selection.source)
  void pauseMain().catch(reportError)

  return () => {
    if (chapterSession !== session) return
    stopChapterPreview(trackId)
    queueMicrotask(() => {
      if (chapterSession !== session) return
      chapterSession = undefined
      releaseMain(true)
    })
  }
}

function pauseSound(resume: boolean) {
  playAttempt += 1
  audio().pause()
  usePreview.setState({ status: 'paused' })
  releaseMain(resume)
}

export function pausePreview() {
  pauseSound(true)
}

export function seekPreview(positionMs: number) {
  const sound = audio()
  if (sound.hasAttribute('src')) sound.currentTime = positionMs / 1000
  usePreview.setState({ positionMs })
}

function resetPreview() {
  previewRequest += 1
  const sound = audio()
  sound.pause()
  sound.removeAttribute('src')
  sound.load()
  usePreview.setState(idle)
}

/** Ends the preview and lets the main player carry on. */
export function stopPreview(source: PreviewSource) {
  if (usePreview.getState().selection?.source !== source) return
  resetPreview()
  releaseMain(true)
}

/** Hands audio over to a new main track while leaving any preview dialog open. */
export async function stopPreviewForPlayback() {
  if (usePreview.getState().selection !== null) resetPreview()
  await relinquishMain(false)
}

/** Stops this view's preview when the view closes or unmounts. */
export function useStopPreviewOnClose(source: PreviewSource, open = true) {
  useEffect(() => (open ? () => stopPreview(source) : undefined), [source, open])
}

/** Releases the preview's audio file before the editor rewrites it. */
export function stopChapterPreview(trackId: Track['id']) {
  const { selection } = usePreview.getState()
  if (selection?.source === 'chapters' && selection.trackId === trackId) stopPreview('chapters')
  return handoff
}

usePlayer.subscribe((state, before) => {
  if (element !== null && (state.volume !== before.volume || state.muted !== before.muted))
    element.volume = mainVolume()
  // The main player stays silent until the preview has paused and handed the audio back.
  if (state.previewActive && state.isPlaying && usePreview.getState().status !== 'paused') {
    pauseSound(false)
  }
})
