import { convertFileSrc } from '@tauri-apps/api/core'
import { useEffect } from 'react'
import { create } from 'zustand'
import { PLAYBACK_FADE_MS, type FoundSong, type Track } from '@/bindings'
import { reportError } from '@/lib/errors'
import { commands, unwrap } from '@/lib/ipc'
import { usePlayer } from '@/lib/player'
import { queries, queryClient } from '@/lib/query'

/** Playback state of a song being previewed. */
export type PreviewStatus = 'loading' | 'playing' | 'paused'
type OnlinePreviewSource = 'dialog' | 'search'
type EditorSource = 'chapters' | 'lyrics'
type LocalPreviewSource = EditorSource | 'playlist-picker'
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

/** Repaint on paused seeks without subscribing React to the running audio clock. */
export function usePausedPreviewPosition(visible = true) {
  return usePreview((state) => (!visible || state.status === 'playing' ? null : state.positionMs))
}

let handoff = Promise.resolve(true)
let mainPause: typeof handoff | undefined
let chapterSession: { rate: number } | undefined

function previewFades() {
  if (usePreview.getState().selection?.source === 'lyrics') return false
  return usePlayer.getState().fades
}

/** Volume of the main player as the audio element takes it, from 0 to 1. */
const mainVolume = () => {
  const { volume, muted } = usePlayer.getState()
  return muted ? 0 : volume / 100
}

/** The one audio element previews play through, made on first use. */
let element: HTMLAudioElement | null = null
let level = 0
let timer: ReturnType<typeof setTimeout> | undefined
let draining: Promise<void> | undefined
let unloading = false

/** Match the main player's sine envelope, including the end of a stream with a known duration. */
function applyVolume(sound: HTMLAudioElement) {
  const remaining = remainingMs(sound)
  const tail = previewFades() && Number.isFinite(remaining)
    ? Math.max(0, Math.min(1, remaining / PLAYBACK_FADE_MS))
    : 1
  sound.volume = mainVolume() * Math.sin(level * tail * Math.PI / 2)
}

function remainingMs(sound: HTMLAudioElement) {
  return (sound.duration - sound.currentTime) * 1000 / sound.playbackRate
}

function updateTail(sound: HTMLAudioElement) {
  if (draining || sound.paused || level !== 1) return
  clearTimeout(timer)
  applyVolume(sound)
  if (!previewFades() || !Number.isFinite(sound.duration)) return
  const untilFade = remainingMs(sound) - PLAYBACK_FADE_MS
  timer = setTimeout(() => updateTail(sound), Math.max(16, untilFade))
}

function fade(sound: HTMLAudioElement, target: 0 | 1, complete: () => void) {
  clearTimeout(timer)
  const start = performance.now()
  const from = level
  const step = () => {
    const elapsed = performance.now() - start
    const instant = !previewFades() || sound.paused || sound.ended || sound.error !== null || !mainVolume()
    const distance = instant ? 1 : elapsed / PLAYBACK_FADE_MS
    level = target ? Math.min(1, from + distance) : Math.max(0, from - distance)
    applyVolume(sound)
    if (level === target) {
      timer = undefined
      complete()
    } else {
      timer = setTimeout(step, 16)
    }
  }
  step()
}

/** A second stop or track change joins the current fade instead of restarting it. */
function silence(sound: HTMLAudioElement, unload: boolean) {
  unloading ||= unload
  draining ??= new Promise<void>((resolve) => fade(sound, 0, resolve)).then(() => {
    sound.pause()
    if (unloading) {
      sound.removeAttribute('src')
      sound.load()
    }
    unloading = false
    draining = undefined
  })
  return draining
}

function audio() {
  if (element !== null) return element
  const made = new Audio()
  made.addEventListener('timeupdate', () => {
    if (!unloading && made.hasAttribute('src')) usePreview.setState({ positionMs: made.currentTime * 1000 })
  })
  made.addEventListener('durationchange', () => {
    if (unloading) return
    if (Number.isFinite(made.duration)) usePreview.setState({ durationMs: made.duration * 1000 })
    updateTail(made)
  })
  made.addEventListener('playing', () => {
    if (!draining && !made.paused && mainPause !== undefined && usePreview.getState().status === 'loading') {
      usePreview.setState({ status: 'playing' })
      fade(made, 1, () => updateTail(made))
    }
  })
  // the finished song stays in the dialog's player, to be played again from its start
  made.addEventListener('ended', () => {
    if (!draining && made.ended) pausePreview()
  })
  made.addEventListener('error', () => {
    const { selection, status } = usePreview.getState()
    if (unloading || made.error === null || selection === null) return
    const directStream = selection.source === 'dialog' && made.src === selection.song.videoUrl
    if (!('trackId' in selection) && !(directStream && status === 'playing')) return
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
    const [applied] = await Promise.all([paused, draining])
    if (!isCurrentAttempt() || usePreview.getState().status !== 'loading') return
    if (!applied) {
      stopPreview(source)
      return
    }

    const sound = audio()
    sound.volume = previewFades() ? 0 : mainVolume()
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
  if (source !== 'search') reportError(error)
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
  const current = usePreview.getState()
  if (isSamePreview(current.selection, selection)) {
    if (current.status === 'paused') {
      usePreview.setState({ status: 'loading' })
      const request = previewRequest
      const paused = pauseMain()
      const start = !unloading && sound.hasAttribute('src') ? playWhenMainIsSilent(request, source) : paused
      await start.catch((error: unknown) => {
        if (request === previewRequest && paused === mainPause) failPreview(source, error)
      })
    }
    return
  }
  const request = ++previewRequest
  const stopped = silence(sound, true)
  usePreview.setState({ ...idle, selection, positionMs, status: 'loading' })
  const paused = pauseMain()
  try {
    const [url] = await Promise.all([resolveUrl(), paused, stopped])
    // another preview started or the preview closed while the address was resolved
    if (request !== previewRequest) return
    sound.src = url
    if (source === 'chapters' || source === 'lyrics') {
      sound.playbackRate = chapterSession?.rate ?? 1
      sound.currentTime = usePreview.getState().positionMs / 1000
    }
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
  return playSelection({ source, song }, () =>
    queryClient.fetchQuery({ ...queries.downloadStream(song.videoUrl), meta: { inline: source === 'dialog' } }),
  )
}

function playLocalPreview(source: LocalPreviewSource, trackId: Track['id'], positionMs?: Track['durationMs']) {
  return playSelection(
    { source, trackId },
    async () => convertFileSrc(await unwrap(commands.chapterPreviewFile(trackId))),
    positionMs,
  )
}

/** Reads the audio clock between timeupdate events for precise lyric marks and animation. */
export function editorPosition(trackId: Track['id'], cursor: number) {
  const { selection, positionMs, status } = usePreview.getState()
  if (selection?.source !== 'lyrics' || selection.trackId !== trackId) return cursor
  if (status === 'loading' || unloading || !element?.hasAttribute('src')) return positionMs
  return Math.round(element.currentTime * 1000)
}

export function playChapterPreview(trackId: Track['id'], positionMs: Track['durationMs']) {
  return playLocalPreview('chapters', trackId, positionMs)
}

export function playLyricsPreview(trackId: Track['id'], positionMs: Track['durationMs']) {
  return playLocalPreview('lyrics', trackId, positionMs)
}

export function playPlaylistSongPreview(trackId: Track['id']) {
  if (chapterSession !== undefined) return Promise.resolve()
  return playLocalPreview('playlist-picker', trackId)
}

/** Holds the main player paused for the lifetime of the chapter editor, including preview pauses and file writes. */
export function beginChapterPreview(trackId: Track['id'], source: EditorSource = 'chapters') {
  const session = { rate: 1 }
  chapterSession = session
  const { selection } = usePreview.getState()
  if (selection !== null) stopPreview(selection.source)
  void pauseMain().catch(reportError)

  return () => {
    if (chapterSession !== session) return
    const stopped = stopChapterPreview(trackId, source)
    chapterSession = undefined
    const request = previewRequest
    void stopped.then(() => {
      if (request === previewRequest) releaseMain(true)
    })
  }
}

export function setEditorPreviewRate(rate: number) {
  if (!chapterSession) return
  chapterSession.rate = rate
  if (unloading || !element || usePreview.getState().selection?.source !== 'lyrics') return
  element.playbackRate = rate
  updateTail(element)
}

function pauseSound(resume: boolean) {
  const request = previewRequest
  const attempt = ++playAttempt
  const sound = audio()
  // Freeze the clock before notifying the lyric painters, even between timeupdate events.
  if (usePreview.getState().selection?.source === 'lyrics' && !sound.paused && !unloading) {
    sound.pause()
    usePreview.setState({ status: 'paused', positionMs: sound.currentTime * 1000 })
  } else {
    usePreview.setState({ status: 'paused' })
  }
  const stopped = silence(sound, false)
  void stopped.then(() => {
    if (request === previewRequest && attempt === playAttempt) releaseMain(resume)
  })
}

export function pausePreview() {
  pauseSound(true)
}

export function seekPreview(positionMs: number) {
  const sound = audio()
  if (!unloading && sound.hasAttribute('src')) {
    sound.currentTime = positionMs / 1000
    updateTail(sound)
  }
  usePreview.setState({ positionMs })
}

function resetPreview() {
  previewRequest += 1
  playAttempt += 1
  const stopped = silence(audio(), true)
  usePreview.setState(idle)
  return stopped
}

/** Ends the preview and lets the main player carry on. */
export function stopPreview(source: PreviewSource) {
  if (usePreview.getState().selection?.source !== source) return
  const stopped = resetPreview()
  const request = previewRequest
  void stopped.then(() => {
    if (request === previewRequest) releaseMain(true)
  })
}

/** Hands audio over to a new main track while leaving any preview dialog open. */
export async function stopPreviewForPlayback() {
  if (element !== null) await resetPreview()
  await relinquishMain(false)
}

/** Stops this view's preview when the view closes or unmounts. */
export function useStopPreviewOnClose(source: PreviewSource, open = true) {
  useEffect(() => (open ? () => stopPreview(source) : undefined), [source, open])
}

/** Releases the preview's audio file before the editor rewrites it. */
export function stopChapterPreview(trackId: Track['id'], source: EditorSource = 'chapters') {
  const { selection } = usePreview.getState()
  if (selection?.source === source && selection.trackId === trackId) stopPreview(source)
  return Promise.all([handoff, draining])
}

usePlayer.subscribe((state, before) => {
  if (element !== null) {
    if (state.volume !== before.volume || state.muted !== before.muted) applyVolume(element)
    if (state.fades !== before.fades) updateTail(element)
  }
  // The main player stays silent until the preview has paused and handed the audio back.
  if (state.previewActive && state.isPlaying && usePreview.getState().status !== 'paused') {
    pauseSound(false)
  }
})
