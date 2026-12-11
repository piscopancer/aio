import { replaceEqualDeep } from '@tanstack/react-query'
import { toast } from 'sonner'
import { create } from 'zustand'
import {
  type PlaybackContext,
  type PlayerState,
  type QueueKey,
  type RepeatMode,
  type TrackId,
  events,
} from '@/bindings'
import { reportError } from '@/lib/errors'
import { plural } from '@/lib/format'
import { commands, unwrap } from '@/lib/ipc'
import { invalidatePlaylists } from '@/lib/query'

/** The whole library in its Songs order, the context of songs played from outside any page. */
export const songsContext = { kind: 'songs' } as const satisfies PlaybackContext
export const SEEK_STEP_SECONDS = 5

const initialState = await commands.getPlayerState()

/** Mirror of the backend player; Rust owns the state and pushes every change. */
export const usePlayer = create<PlayerState>()(() => initialState)

type SeekRequest = { key: QueueKey; positionMs: PlayerState['positionMs'] }
let pendingSeek: SeekRequest | null = null

/** Takes a full state from the backend, keeping the objects of the queue, its tracks and the context that did not change, so a pause, a volume step or a shuffle does not hand every reader of the playing track a new copy of it; queue items are matched by key, as a shuffle moves them. */
function receive(next: PlayerState) {
  usePlayer.setState((state) => {
    const before = new Map(state.queue.map((item) => [item.key, item]))
    const queue = next.queue.map((item) => replaceEqualDeep(before.get(item.key), item))
    const positionMs = seekFor(next)?.positionMs ?? next.positionMs
    return replaceEqualDeep(state, { ...next, queue, positionMs })
  })
}

/** Subscribes the mirror to backend events, then re-reads the state to cover changes made before the subscription. */
export async function syncPlayer() {
  await Promise.all([
    events.playerStateChanged.listen(({ payload }) => receive(payload)),
    events.playbackProgress.listen(({ payload }) => {
      if (seekFor(usePlayer.getState()) === null) usePlayer.setState(payload)
    }),
  ])
  receive(await commands.getPlayerState())
}

export function currentItem(state: PlayerState) {
  return state.index === null ? undefined : state.queue[state.index]
}

function seekFor(state: PlayerState) {
  return pendingSeek !== null && currentItem(state)?.key === pendingSeek.key ? pendingSeek : null
}

/** Send one seek at a time and keep only the latest target while the decoder is busy. */
async function applySeeks() {
  while (pendingSeek !== null) {
    const request = pendingSeek
    try {
      if (seekFor(usePlayer.getState()) !== request) continue
      await commands.seek(request.positionMs)
      if (pendingSeek !== request) continue

      const state = await commands.getPlayerState()
      if (seekFor(usePlayer.getState()) === request && currentItem(state)?.key === request.key) {
        usePlayer.setState({ positionMs: state.positionMs })
      }
    } catch (error) {
      reportError(error)
    } finally {
      if (pendingSeek === request) pendingSeek = null
    }
  }
}

function seek(positionMs: PlayerState['positionMs']) {
  const item = currentItem(usePlayer.getState())
  if (item === undefined) return

  const start = pendingSeek === null
  pendingSeek = { key: item.key, positionMs }
  usePlayer.setState({ positionMs })
  if (start) void applySeeks()
}

export function sameContext(a: PlaybackContext, b: PlaybackContext) {
  if (a.kind === 'genre') return b.kind === 'genre' && a.name === b.name
  return a.kind === b.kind && (!('id' in a) || ('id' in b && a.id === b.id))
}

/** Whether a card or button of `context` stands for what plays: the song `trackId`, wherever it was started from, or
 * else the context itself, when the queue was started from it. */
function isPlayingFrom(state: PlayerState, context: PlaybackContext, trackId?: TrackId) {
  return trackId === undefined
    ? state.context !== null && sameContext(state.context, context)
    : currentItem(state)?.track.id === trackId
}

/** Whether `context`, or its song `trackId`, is what plays; see `isPlayingFrom`. */
export function useIsPlayingFrom(context: PlaybackContext, trackId?: TrackId) {
  return usePlayer((state) => isPlayingFrom(state, context, trackId))
}

/** Stable identity of the source of a queue. */
export function contextKey(context: PlaybackContext) {
  if (context.kind === 'genre') return `genre:${context.name}`
  return 'id' in context ? `${context.kind}:${context.id}` : context.kind
}

/** Custom track order of each song table on screen, by `contextKey`, so playback follows what is shown. */
const shownOrders = new Map<string, TrackId[]>()

/** Makes playing `context` follow `order` until the returned function is called. */
export function showOrder(context: PlaybackContext, order: TrackId[]) {
  const key = contextKey(context)
  shownOrders.set(key, order)
  return () => {
    if (shownOrders.get(key) === order) shownOrders.delete(key)
  }
}

function report(action: Promise<unknown>) {
  action.catch(reportError)
}

/** Player commands; outcomes arrive through `usePlayer`, failures as toasts. */
export const player = {
  play: (context: PlaybackContext, startTrackId: TrackId | null = null) =>
    report(
      // a playlist played moves up among the recently played in the sidebar
      unwrap(commands.play(context, startTrackId, shownOrders.get(contextKey(context)) ?? null)).then(async () => {
        if (context.kind === 'playlist') await invalidatePlaylists()
      }),
    ),
  /** Toggles when `context`, or its song `trackId`, is already playing, otherwise starts it from the top or from that song. */
  playOrToggle: (context: PlaybackContext, trackId?: TrackId) => {
    if (isPlayingFrom(usePlayer.getState(), context, trackId)) player.toggle()
    else player.play(context, trackId)
  },
  enqueue: (trackIds: TrackId[]) =>
    report(
      unwrap(commands.enqueueTracks(trackIds)).then(() =>
        toast.success(`Added ${plural(trackIds.length, 'song')} to queue`),
      ),
    ),
  jump: (key: QueueKey) => report(commands.playQueueEntry(key)),
  remove: (key: QueueKey) => report(commands.removeFromQueue(key)),
  toggle: () => report(commands.togglePlayback()),
  next: () => report(commands.nextTrack()),
  previous: () => report(commands.previousTrack()),
  seek,
  setVolume: (volume: number) => report(unwrap(commands.setVolume(volume))),
  adjustVolume: (step: number) => report(commands.adjustVolume(step)),
  setMuted: (muted: boolean) => report(commands.setMuted(muted)),
  setShuffle: (shuffle: boolean) => report(commands.setShuffle(shuffle)),
  setRepeat: (repeat: RepeatMode) => report(commands.setRepeat(repeat)),
  setFades: (fades: boolean) => report(commands.setFades(fades)),
  setCrossfade: (seconds: number) => report(unwrap(commands.setCrossfade(seconds))),
  setDiscordStatus: (shown: boolean) => report(commands.setDiscordStatus(shown)),
}

/** The longest crossfade in seconds, as the backend allows it. */
export const CROSSFADE_MAX = 12

/** Step of the repeat button: off, then the whole queue, then the current track. */
export const nextRepeat = { off: 'all', all: 'one', one: 'off' } as const satisfies Record<RepeatMode, RepeatMode>
