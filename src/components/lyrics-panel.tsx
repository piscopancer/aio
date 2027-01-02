import { useMutation, useQuery } from '@tanstack/react-query'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import {
  ArrowLeftToLineIcon,
  ArrowRightToLineIcon,
  CheckIcon,
  CircleAlertIcon,
  CopyIcon,
  ImageIcon,
  ImageOffIcon,
  Maximize2Icon,
  Minimize2Icon,
  SaveIcon,
  XIcon,
} from 'lucide-react'
import { AnimatePresence, type AnimationPlaybackControls, type MotionValue, animate, motion, useMotionValue } from 'motion/react'
import {
  type CSSProperties,
  type ComponentProps,
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  type LyricsView as FoundLyrics,
  type LyricLine,
  type SongLyrics,
  type LyricsOrigin,
  PLAYBACK_FADE_MS,
  type Track,
  type TrackId,
} from '@/bindings'
import { DuplicateWarning, VersionFields, VersionPicker, duplicateLyrics, emptyVersion, translation } from '@/components/lyric-versions'
import { Cover, SourceCover } from '@/components/cover'
import { CoverGradient } from '@/components/cover-gradient'
import { HintIconButton } from '@/components/hint-icon-button'
import { type BlossomTiming, LyricBlossom, useActiveBlossom } from '@/components/lyric-blossom'
import { Marquee } from '@/components/marquee'
import { Transport, VolumeControl } from '@/components/player-bar'
import { TumbleweedMessage } from '@/components/tumbleweed-message'
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ScreenReaderStatus } from '@/components/ui/screen-reader-status'
import { TextSkeletonLine } from '@/components/ui/text-skeleton'
import { reportError } from '@/lib/errors'
import { errorContext } from '@/lib/toasts'
import { credit, webCoverSource } from '@/lib/format'
import {
  FULLSCREEN_LYRICS_KEYS,
  LYRICS_COVER_KEYS,
  LYRICS_KEYS,
  type LyricsView,
  setLyricsView,
  toggleLyricsCover,
  togglePanel,
  useLayout,
} from '@/lib/layout'
import { type Backing, USER_SCROLL_HOLD_MS, backingByLine, lyricGraphemes, lyricProgress } from '@/lib/lrc'
import { currentItem, player, usePlayer } from '@/lib/player'
import { mutations, queries } from '@/lib/query'
import { cn } from '@/lib/utils'
import { create } from 'zustand'

/** Text size of the lyrics in the side panel, expanded over the library, and on the full-screen stage beside the cover. */
const lineText = { panel: 'text-2xl/snug', wide: 'text-4xl/tight', stage: 'text-4xl/tight' } as const
type Size = keyof typeof lineText

/** The centred band the stage lays its cover and lyrics in, as wide as both together. */
const STAGE_BAND = 'mx-auto w-full max-w-6xl px-6 lg:px-12'

/** The playing song, whose lyrics are shown on the flowing colours of its cover. */
const usePlayingTrack = () => usePlayer((state) => currentItem(state)?.track)

/** How long the mouse rests before the full-screen lyrics hide their controls and the pointer. */
const IDLE_MS = 3000
const idleControlsClass = 'opacity-0 focus-within:opacity-100 [&:not(:focus-within)]:pointer-events-none'

/** How long the copy button shows that the lyrics were copied. */
const COPIED_MS = 2000

/** Lyrics that have words to copy or save, timed or not. */
type TextLyrics = Extract<FoundLyrics, { text: string }>

const hasText = (lyrics: FoundLyrics | null | undefined): lyrics is TextLyrics =>
  lyrics !== undefined && lyrics !== null && 'text' in lyrics

const useChoice = create<{ track: TrackId | null; index: number }>()(() => ({ track: null, index: 0 }))

function useShownLyrics(track: TrackId) {
  const lyrics = useQuery(queries.lyrics(track))
  const song = lyrics.data
  const fromFile = !!song?.versions.length
  const { data } = useQuery({ ...queries.lrclibLyrics(track), enabled: fromFile })
  const preview = (fromFile ? data : song?.fallback) ?? undefined
  const lrclib = hasText(preview) ? preview : null
  const showTranslation = useLayout((state) => state.showTranslation)
  const choice = useChoice((state) => state.track === track ? state.index : 0)
  const versions = song?.id3Lyrics ? song.versions : song?.versions.slice(0, 1) ?? []
  const isTranslation = (i: number) => versions[i]?.description.trim().toLowerCase() === translation.toLowerCase()
  const translated = showTranslation ? versions.findIndex((_, i) => isTranslation(i)) : -1
  const originals = versions.flatMap((_, i) => translated >= 0 && isTranslation(i) ? [] : [i])
  const onlyTranslations = fromFile && !originals.length
  const available = onlyTranslations ? [0] : originals
  const selected = choice === -1 && lrclib && !onlyTranslations ? -1 : available.includes(choice) ? choice : available[0] ?? -1
  const shown = selected === -1 ? preview : song?.views[selected]
  const subtitle = onlyTranslations ? undefined : song?.views[translated]
  return { lyrics, lrclib: onlyTranslations ? null : lrclib, shown, subtitle, available, selected }
}

function subtitles(main: TextLyrics, subtitle: TextLyrics) {
  const words = (value: TextLyrics) => value.kind === 'plain' ? value.text.split('\n') : value.lines.map((l) => l.text)
  const lines = words(subtitle).filter((text) => text.trim())
  let next = 0
  return words(main).map((text) => text.trim() ? lines[next++] : undefined)
}

function TranslationLine({ text }: { text: string }) {
  return <span className="block text-[0.7em] font-normal italic opacity-75">{text}</span>
}

/** A round button over the tinted lyrics, with its hint. */
function StageButton({
  label,
  keys,
  onClick,
  children,
}: {
  label: string
  keys?: readonly string[]
  onClick: () => void
  children: ReactNode
}) {
  return (
    <HintIconButton
      aria-label={label}
      {...(keys && { keys })}
      className="hover:bg-foreground/10"
      onClick={onClick}
    >
      {children}
    </HintIconButton>
  )
}

const viewChange = {
  panel: { label: 'Expand', Icon: ArrowLeftToLineIcon, to: 'expanded' },
  expanded: { label: 'Collapse', Icon: ArrowRightToLineIcon, to: 'panel' },
  fullscreen: { label: 'Exit full screen', Icon: Minimize2Icon, to: 'panel' },
} as const satisfies Record<LyricsView, { label: string; Icon: typeof ArrowLeftToLineIcon; to: LyricsView }>

/** Buttons that move the lyrics between their views and close them; each view offers the ones leading elsewhere. */
function ViewButtons({ view }: { view: LyricsView }) {
  const coverVisible = useLayout((state) => state.lyricsCoverVisible)
  const { label, Icon, to } = viewChange[view]
  return (
    <div className="flex items-center">
      <StageButton key={view} label={label} onClick={() => setLyricsView(to)}>
        <Icon />
      </StageButton>
      <StageButton
        label={coverVisible ? 'Hide cover' : 'Show cover'}
        keys={LYRICS_COVER_KEYS}
        onClick={toggleLyricsCover}
      >
        {coverVisible ? <ImageIcon /> : <ImageOffIcon />}
      </StageButton>
      {view !== 'fullscreen' && (
        <StageButton label="Full screen" keys={FULLSCREEN_LYRICS_KEYS} onClick={() => setLyricsView('fullscreen')}>
          <Maximize2Icon />
        </StageButton>
      )}
      <StageButton label="Close" keys={LYRICS_KEYS} onClick={() => togglePanel('lyrics')}>
        <XIcon />
      </StageButton>
    </div>
  )
}

/** Right panel with the lyrics of the playing song, following the song line by line when they are timed. */
export function LyricsPanel() {
  const track = usePlayingTrack()
  const visible = useLayout((state) => state.lyricsView === 'panel')
  useLayoutEffect(() => {
    useChoice.setState({ track: null, index: 0 })
  }, [track?.id])

  return (
    <aside data-lyrics-view className="relative isolate flex w-105 shrink-0 flex-col overflow-hidden rounded-lg">
      {visible && <CoverGradient cover={track?.online ? null : track?.cover ?? null} />}
      <header className="flex items-center justify-between gap-2 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="font-bold">Lyrics</h2>
          {track !== undefined && !track.online && <LyricsActions track={track} />}
        </div>
        <ViewButtons view="panel" />
      </header>
      <PlayingLyrics track={track} size="panel" />
    </aside>
  )
}

/** Puts the window into full screen while mounted and takes it out when gone, even if F11 had put it there before. */
function useWindowFullscreen() {
  useEffect(() => {
    const window = getCurrentWindow()
    void window.setFullscreen(true)
    return () => void window.setFullscreen(false)
  }, [])
}

/** Whether the mouse moved within the last few seconds over the element the handler is put on. */
function useAwake() {
  const [awake, setAwake] = useState(true)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const wake = useCallback(() => {
    setAwake(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setAwake(false), IDLE_MS)
  }, [])
  useEffect(() => {
    wake()
    return () => clearTimeout(timer.current)
  }, [wake])
  return { awake, wake }
}

/** Large lyrics beside a large cover of the song: over the library and panel area, or over the whole screen with the player's controls showing while the mouse moves; Escape goes back to the panel. */
export function LyricsStage({ view }: { view: Exclude<LyricsView, 'panel'> }) {
  return view === 'fullscreen' ? (
    <FullscreenStage />
  ) : (
    <Stage view={view} className="absolute inset-0 z-30 rounded-lg" />
  )
}

function FullscreenStage() {
  useWindowFullscreen()
  const { awake, wake } = useAwake()
  useEffect(
    () =>
      usePlayer.subscribe((state, previous) => {
        if (state.volume !== previous.volume || state.muted !== previous.muted) wake()
      }),
    [wake],
  )
  return (
    <Stage
      view="fullscreen"
      awake={awake}
      onMouseMove={wake}
      className={cn('fixed inset-0 z-50', !awake && 'cursor-none')}
    >
      <footer
        className={cn(
          'absolute inset-x-0 bottom-0 z-10 grid grid-cols-[minmax(9rem,1fr)_minmax(0,42rem)_minmax(9rem,1fr)] items-center gap-2 px-4 pt-12 pb-6 transition-opacity duration-300',
          !awake && idleControlsClass,
        )}
      >
        <div className="col-start-2 min-w-0">
          <Transport />
        </div>
        <div className="justify-self-end">
          <VolumeControl />
        </div>
      </footer>
    </Stage>
  )
}

function Stage({
  view,
  awake = true,
  onMouseMove,
  className,
  children,
}: {
  view: Exclude<LyricsView, 'panel'>
  awake?: boolean
  onMouseMove?: () => void
  className: string
  children?: ReactNode
}) {
  const track = usePlayingTrack()
  const coverVisible = useLayout((state) => state.lyricsCoverVisible)
  const showCover = coverVisible && track !== undefined
  const size = showCover ? 'stage' : 'wide'

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // a dialog over the stage closes on its own Escape, marking the key as taken
      if (event.key === 'Escape' && !event.defaultPrevented) setLyricsView('panel')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div data-lyrics-view onMouseMove={onMouseMove} className={cn('isolate flex overflow-hidden', className)}>
      <CoverGradient cover={track?.online ? null : track?.cover ?? null} />
      <div
        className={cn(
          'absolute top-3 right-3 z-10 flex items-center gap-2 transition-opacity duration-300',
          !awake && idleControlsClass,
        )}
      >
        {track !== undefined && !track.online && <LyricsActions track={track} />}
        <ViewButtons view={view} />
      </div>
      <PlayingLyrics track={track} size={size} />
      {/* the cover lies over the scrolling lyrics, so their scroll bar can run along the stage's edge */}
      {showCover && (
        <div className="pointer-events-none absolute inset-0 flex items-center">
          <div className={STAGE_BAND}>
            <div className="pointer-events-auto flex w-2/5 max-w-[55vh] flex-col gap-6" data-lyrics-cover>
              {track.online
                ? <SourceCover source={webCoverSource(track.cover)} className="aspect-square size-auto w-full shadow-2xl" />
                : <Cover src={track.cover} kind="track" className="aspect-square size-auto w-full shadow-2xl" />}
              <div className="flex min-w-0 flex-col gap-1">
                <Marquee play="always" className="text-3xl font-bold">
                  {track.title}
                </Marquee>
                {track.artists.length > 0 && (
                  <Marquee play="always" className="text-xl text-foreground/70">
                    {credit(track.artists)}
                  </Marquee>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {children}
    </div>
  )
}

/** Where the lyrics go: the whole panel below its header, or the stage's column beside the cover with the scroll bar at the stage's edge; text that does not scroll sits in the middle. `ref` gets the element that scrolls. */
function LyricsArea({
  size,
  scrolls = false,
  hideScrollbar = false,
  ref,
  children,
  ...handlers
}: Pick<ComponentProps<'div'>, 'ref' | 'onWheel' | 'onTouchMove' | 'children'> & {
  size: Size
  scrolls?: boolean
  /** Hides the scroll bar while the lyrics scroll by themselves. */
  hideScrollbar?: boolean
}) {
  const place = size === 'panel' ? 'relative min-h-0 flex-1' : 'absolute inset-0'
  const width = { panel: 'w-full px-6', wide: 'mx-auto w-full max-w-4xl px-6 lg:px-12', stage: STAGE_BAND }[size]
  const column = (
    <div className={width}>
      <div className={size === 'stage' ? 'ml-[calc(40%+1.5rem)] lg:ml-[calc(40%+4rem)]' : undefined}>{children}</div>
    </div>
  )
  // the scroll area sits inside its place, as Radix pins its root to `position: relative`, which would undo `absolute`
  return scrolls ? (
    <div className={place} {...handlers}>
      <ScrollArea viewportRef={ref} hideScrollbar={hideScrollbar} className="size-full">
        {column}
      </ScrollArea>
    </div>
  ) : (
    <div ref={ref} className={cn(place, 'flex items-center')} {...handlers}>
      {column}
    </div>
  )
}

function MissingLyrics({ size }: { size: Size }) {
  return (
    <LyricsArea size={size}>
      <TumbleweedMessage wide={size !== 'panel'}>No lyrics found</TumbleweedMessage>
    </LyricsArea>
  )
}

function PlayingLyrics({ track, size }: { track: Track | undefined; size: Size }) {
  if (track?.online) return <MissingLyrics size={size} />
  return track === undefined ? (
    <LyricsArea size={size}>
      <Message>Nothing is playing</Message>
    </LyricsArea>
  ) : (
    <TrackLyrics key={track.id} track={track} size={size} />
  )
}

function TrackLyrics({ track, size }: { track: Track; size: Size }) {
  const { lyrics, shown: data, subtitle, selected } = useShownLyrics(track.id)
  const translations = useMemo(() => hasText(data) && hasText(subtitle) ? subtitles(data, subtitle) : undefined, [data, subtitle])
  const message = (icon: ReactNode, text: string) => (
    <LyricsArea size={size}>
      <Message icon={icon}>{text}</Message>
    </LyricsArea>
  )
  if (lyrics.error !== null) return message(<CircleAlertIcon className="text-destructive" />, lyrics.error.message)
  if (data === undefined) {
    return (
      <LyricsArea size={size}>
        <ScreenReaderStatus>Looking for lyrics…</ScreenReaderStatus>
        <div aria-hidden="true" className={cn(lineText[size], 'flex translate-y-[calc(50%_-_0.5lh)] flex-col gap-2')}>
          {['w-4/5', 'w-3/5', 'w-11/12', 'w-2/3', 'w-1/2'].map((width) => (
            <TextSkeletonLine key={width} barClassName={`h-[0.65em] ${width}`} />
          ))}
        </div>
      </LyricsArea>
    )
  }
  switch (data.kind) {
    case 'missing':
      return <MissingLyrics size={size} />
    case 'instrumental':
      return message(null, '♪ Instrumental ♪')
    case 'plain':
      return (
        <LyricsArea size={size} scrolls>
          <p className={cn(lineText[size], 'py-6 font-bold whitespace-pre-line select-text')}>
            {translations ? data.text.split('\n').map((line, i) => (
              <span className="block min-h-[1lh]" key={i}>
                {line}
                {translations[i] && <TranslationLine text={translations[i]} />}
              </span>
            )) : data.text}
          </p>
          <Credit origin={data.origin} />
        </LyricsArea>
      )
    case 'synced':
      // the other version starts afresh, following the song from its own lines
      return <PlayingSyncedLyrics key={selected} translations={translations} lyrics={data} duration={track.durationMs} size={size} />
    default:
      return data satisfies never
  }
}

/** Moves playback to `ms`, showing the new position at once instead of waiting for the next progress event. */
function seekTo(ms: number) {
  usePlayer.setState({ positionMs: ms })
  player.seek(ms)
}

/** Which way each arrow key moves through the lines. */
const LINE_STEPS = { ArrowLeft: -1, ArrowRight: 1 } as const

const isStepKey = (key: string): key is keyof typeof LINE_STEPS => key in LINE_STEPS

/** Lines away from the sung one at which the blur stops growing, so lines farther off look the same. */
const LOOK_DISTANCE = 4

/** Index of the last timestamp at or before `ms`, or -1 before the first one. */
function indexAt(lines: readonly Pick<LyricLine, 'startMs'>[], ms: LyricLine['startMs']) {
  let start = 0
  let end = lines.length
  while (start < end) {
    const middle = Math.floor((start + end) / 2)
    const line = lines[middle]
    if (line !== undefined && line.startMs <= ms) start = middle + 1
    else end = middle
  }
  return start - 1
}

/** The sung line without word stamps fills white from the top down to `--fill`, from 0 to 1, over the dimmed rest as the unsung words of a stamped line are, glowing the more it fills. */
const lineFilling = (direction: 'right' | 'bottom', edge = '0.15em') => ({
  backgroundImage:
    `linear-gradient(to ${direction}, var(--foreground) calc(var(--fill, 0) * 100% - ${edge}), color-mix(in oklab, var(--foreground) 45%, transparent) calc(var(--fill, 0) * 100% + ${edge}))`,
  backgroundClip: 'text',
  color: 'transparent',
  filter:
    'drop-shadow(0 0 calc(var(--fill, 0) * 0.3em) color-mix(in oklab, var(--foreground) calc(var(--fill, 0) * 70%), transparent))',
}) satisfies CSSProperties
const verticalFill = lineFilling('bottom')
const wordFill = lineFilling('right', 'min(0.35em, var(--fill) * 100%, (1 - var(--fill)) * 100%)')
const letterWaveThresholdMs = 1500
const wordReleaseMs = 420
const maxLetterReleaseMs = 1500
const waveStyle = {
  '--lyric-drop-ms': 240,
  '--lyric-shrink-delay-ms': 100,
  '--lyric-release-ms': wordReleaseMs,
  '--lyric-long-ms': letterWaveThresholdMs,
} as CSSProperties

/** Reads the playback position in milliseconds, moved on smoothly between the player's quarter-second reports. */
function usePlaybackClock(duration: Track['durationMs']) {
  const { positionMs, isPlaying } = usePlayer.getState()
  const base = useRef({ positionMs, at: performance.now(), runFor: isPlaying ? Infinity : 0 })
  const [pausedPosition, setPausedPosition] = useState<number | null>(isPlaying ? null : positionMs)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let riseStart = -Infinity
    const initial = usePlayer.getState()
    base.current = { positionMs: initial.positionMs, at: performance.now(), runFor: initial.isPlaying ? Infinity : 0 }
    setPausedPosition(initial.isPlaying ? null : initial.positionMs)
    const unsubscribe = usePlayer.subscribe((state, before) => {
      const sameTrack = currentItem(state)?.key === currentItem(before)?.key
      if (sameTrack && state.positionMs === before.positionMs && state.isPlaying === before.isPlaying) return
      clearTimeout(timer)
      const at = performance.now()
      if (state.isPlaying && (!before.isPlaying || !sameTrack)) {
        // A quick resume reverses the unfinished fade from its current level.
        const remaining = sameTrack ? Math.max(0, base.current.at + base.current.runFor - at) : 0
        riseStart = state.fades ? at - remaining : -Infinity
      }
      // The native player stops reporting progress on pause, but its source advances at
      // normal speed until the volume reaches zero. A seek or resume replaces this estimate.
      const fading = sameTrack && before.isPlaying && !state.isPlaying && state.fades && !state.previewActive
      const tail = fading ? Math.min(PLAYBACK_FADE_MS, at - riseStart, Math.max(0, duration - state.positionMs)) : 0
      base.current = { positionMs: state.positionMs, at, runFor: state.isPlaying ? Infinity : tail }
      if (tail > 0) {
        const end = state.positionMs + tail
        timer = setTimeout(() => setPausedPosition(end), Math.ceil(tail))
      } else if (!state.isPlaying || !before.isPlaying) {
        setPausedPosition(state.isPlaying ? null : state.positionMs)
      }
    })
    return () => {
      unsubscribe()
      clearTimeout(timer)
    }
  }, [duration])
  const clock = useCallback(() => {
    const { positionMs, at, runFor } = base.current
    return positionMs + Math.min(runFor, performance.now() - at)
  }, [])
  return { clock, pausedPosition }
}

function PlayingSyncedLyrics({ lyrics, translations, duration, size }: {
  translations: (string | undefined)[] | undefined
  lyrics: Extract<FoundLyrics, { kind: 'synced' }>
  duration: Track['durationMs']
  size: Size
}) {
  const { clock, pausedPosition } = usePlaybackClock(duration)
  const view = useLayout((state) => state.lyricsView)
  const backing = useMemo(() => backingByLine(lyrics.text, duration), [lyrics.text, duration])
  if (size === 'panel' && view !== 'panel') return null
  return (
    <SyncedLyrics
      lines={lyrics.lines}
      translations={translations}
      backing={backing}
      duration={duration}
      origin={lyrics.origin}
      size={size}
      clock={clock}
      pausedPosition={pausedPosition}
      onSeek={seekTo}
      keyboardSeek
      animateLetters={size === 'panel' || view === 'fullscreen'}
    />
  )
}

export function SyncedLyrics({
  lines,
  translations,
  backing,
  duration,
  origin,
  size,
  clock,
  pausedPosition,
  onSeek,
  keyboardSeek = false,
  animateLetters = true,
}: {
  lines: LyricLine[]
  translations?: (string | undefined)[] | undefined
  backing: (Backing | null)[]
  duration: Track['durationMs']
  origin?: LyricsOrigin
  size: Size
  clock: () => number
  pausedPosition: number | null
  onSeek: (ms: number) => void
  keyboardSeek?: boolean
  animateLetters?: boolean
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const scrolling = useRef<AnimationPlaybackControls | null>(null)
  const userScrolledAt = useRef(-Infinity)
  const boundaries = useMemo(
    () => backing.flatMap((bg) => bg?.text ? [bg, { startMs: bg.endMs }, { startMs: bg.endMs + maxLetterReleaseMs }] : []).sort((a, b) => a.startMs - b.startMs),
    [backing],
  )
  const [position, setPosition] = useState(clock)
  const playback = useMotionValue(position)
  const active = indexAt(lines, position)
  const blossom = useActiveBlossom(listRef, scrollRef, lines, active, duration, origin?.kind === 'lrclib')
  const backingIndex = indexAt(boundaries, position)
  const [seekStart, setSeekStart] = useState(-Infinity)
  const seekLine = useCallback((ms: number) => {
    setSeekStart(ms)
    setPosition(ms)
    playback.set(ms)
    onSeek(ms)
  }, [onSeek, playback])
  // Only voices that ended during continuous playback can still be settling.
  const releaseStart = Math.max(seekStart, position - maxLetterReleaseMs)
  const releasingFrom = indexAt(lines, releaseStart)
  // Render only when a main or backing voice starts or ends.
  useEffect(() => {
    let frame = 0
    const tick = () => {
      const ms = clock()
      playback.set(ms)
      if (seekStart !== -Infinity && (ms < seekStart || ms >= seekStart + maxLetterReleaseMs)) {
        setSeekStart(-Infinity)
        setPosition(ms)
      } else if (
        indexAt(lines, ms) !== active ||
        indexAt(lines, Math.max(seekStart, ms - maxLetterReleaseMs)) !== releasingFrom ||
        indexAt(boundaries, ms) !== backingIndex
      ) setPosition(ms)
      if (pausedPosition === null) frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [lines, clock, active, boundaries, backingIndex, releasingFrom, playback, pausedPosition, seekStart])

  // Match the native scroll limits to the same line centers used by playback.
  useLayoutEffect(() => {
    const container = scrollRef.current
    const list = listRef.current
    if (!container || !list || !lines.length) return
    const firstLine = list.children.item(0)
    const lastLine = list.children.item(lines.length - 1)
    if (!(firstLine instanceof HTMLElement) || !(lastLine instanceof HTMLElement)) return
    const credit = lastLine.nextElementSibling
    const update = () => {
      const height = container.clientHeight
      const top = (height - firstLine.offsetHeight) / 2
      const bottom = (height - lastLine.offsetHeight) / 2 - (credit?.clientHeight ?? 0)
      list.style.paddingTop = `${Math.max(0, top)}px`
      list.style.paddingBottom = `${Math.max(0, bottom)}px`
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(container)
    observer.observe(firstLine)
    observer.observe(lastLine)
    if (credit) observer.observe(credit)
    return () => observer.disconnect()
  }, [lines.length, origin?.kind])

  const first = useRef(true)
  useEffect(() => {
    const container = scrollRef.current
    if (container === null || performance.now() - userScrolledAt.current < USER_SCROLL_HOLD_MS) return
    const line = container.querySelector<HTMLElement>(`[data-index="${Math.max(active, 0)}"]`)
    if (line === null) return
    const target = Math.max(0, line.offsetTop + line.offsetHeight / 2 - container.clientHeight / 2)
    scrolling.current?.stop()
    if (first.current) {
      first.current = false
      container.scrollTop = target
      return
    }
    scrolling.current = animate(container.scrollTop, target, {
      type: 'spring',
      stiffness: 90,
      damping: 20,
      onUpdate: (top) => {
        container.scrollTop = top
      },
    })
  }, [active, size])

  // the scroll bar shows only while the user steers, not while the lyrics follow the song
  const [steering, setSteering] = useState(false)
  const steeringTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => {
    clearTimeout(steeringTimer.current)
    scrolling.current?.stop()
  }, [])

  // Only the playing lyrics handle arrow keys, not the search preview.
  useEffect(() => {
    if (!keyboardSeek) return
    const onKeyDown = (event: KeyboardEvent) => {
      // a focused field, slider or menu handles its own arrows first
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
      if (!isStepKey(event.key)) return
      const step = LINE_STEPS[event.key]
      const line = lines[Math.min(Math.max(active + step, 0), lines.length - 1)]
      if (line === undefined) return
      event.preventDefault()
      // a jump asked for by key is followed at once, even right after scrolling by hand
      userScrolledAt.current = -Infinity
      seekLine(line.startMs)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [keyboardSeek, lines, active, seekLine])

  const holdScroll = () => {
    userScrolledAt.current = performance.now()
    scrolling.current?.stop()
    setSteering(true)
    clearTimeout(steeringTimer.current)
    steeringTimer.current = setTimeout(() => setSteering(false), USER_SCROLL_HOLD_MS)
  }

  return (
    <LyricsArea
      size={size}
      scrolls
      hideScrollbar={!steering}
      ref={scrollRef}
      onWheel={holdScroll}
      onTouchMove={holdScroll}
    >
      <div ref={listRef} className="flex flex-col">
        {lines.map((line, index) => (
          <SungLine
            // the same line can be sung twice, so its place keys it
            key={index}
            line={line}
            onSeek={seekLine}
            subtitle={translations?.[index]}
            backing={backing[index]}
            backingActive={isBackingActive(backing[index], position)}
            backingReleasing={isBackingReleasing(backing[index], position, releaseStart)}
            playback={playback}
            end={lines[index + 1]?.startMs ?? duration}
            blossom={index === active ? blossom : undefined}
            animateLetters={animateLetters}
            releasing={index >= releasingFrom && index < active}
            index={index}
            distance={Math.min(Math.max(index - active, -LOOK_DISTANCE), LOOK_DISTANCE)}
            size={size}
          />
        ))}
        {origin && <Credit origin={origin} />}
      </div>
    </LyricsArea>
  )
}

const voiceTransition = { type: 'spring', stiffness: 200, damping: 26 } as const

/** A line of timed lyrics, dimmed and blurred by its distance from the sung one. */
const SungLine = memo(function SungLine({
  line,
  subtitle,
  onSeek,
  backing,
  backingActive,
  backingReleasing,
  index,
  distance,
  blossom,
  size,
  playback,
  end,
  animateLetters,
  releasing,
}: {
  line: LyricLine
  subtitle: string | undefined
  onSeek: (ms: number) => void
  backing: Backing | null | undefined
  backingActive: boolean
  backingReleasing: boolean
  index: number
  /** Lines from the sung one, cut at `LOOK_DISTANCE` either way, beyond which every line looks the same. */
  distance: number
  blossom: BlossomTiming | undefined
  size: Size
  playback: MotionValue<number>
  end: number
  animateLetters: boolean
  releasing: boolean
}) {
  const mainWave = animateLetters && line.words.length > 0
  const backingWave = animateLetters && !!backing?.words.length
  const current = distance === 0
  const away = Math.abs(distance)
  const prepareScale = away <= 1 && 'will-change-transform'
  const opacity = current ? 1 : distance < 0 ? 0.65 : 0.35
  const blur = `blur(${away * 0.5}px)`
  return (
    <button
      type="button"
      data-index={index}
      data-current={current || undefined}
      aria-label={
        (mainWave && (current || releasing)) || (backingWave && (backingActive || backingReleasing))
          ? [line.text, backing?.text].filter(Boolean).join(' ')
          : undefined
      }
      onClick={() => onSeek(line.startMs)}
      className="group/line w-full cursor-pointer py-2 text-left"
    >
      <motion.span
        initial={false}
        animate={{
          // the lines already sung stay whiter than those still to come, as if the fill had left its trace on them
          opacity: line.text ? opacity : 1,
          // the sung line stands about a fifth larger than the rest
          scale: current || !line.text ? 1 : 0.83,
          filter: line.text ? blur : 'none',
        }}
        transition={voiceTransition}
        className={cn(lineText[size], 'block origin-left font-bold group-hover/line:opacity-100!', prepareScale)}
      >
        {!line.text ? (
          <span className="block h-[1lh]">
            <span className="sr-only">♪</span>
            <AnimatePresence>
              {blossom && <LyricBlossom key={line.startMs} playback={playback} timing={blossom} />}
            </AnimatePresence>
          </span>
        ) : current || (releasing && mainWave) ? (
          <SungVoice
            line={line}
            end={end}
            playback={playback}
            animateLetters={mainWave}
          />
        ) : (
          restingVoice(line, mainWave)
        )}
        {subtitle && <TranslationLine text={subtitle} />}
      </motion.span>
      {backing?.text && (
        <motion.span
          initial={false}
          animate={{
            opacity: current || backingActive ? 0.35 : 0.75 * opacity,
            scale: backingActive ? 1 : 0.83,
            filter: backingActive ? 'blur(0px)' : blur,
          }}
          transition={voiceTransition}
          style={!line.text ? { translate: '0 var(--blossom-shift, 0px)' } : {}}
          className={cn(lineText[size], 'mt-1 block origin-left font-bold', prepareScale)}
        >
          <span data-blossom-backing={!line.text || undefined} className="block text-[0.7em]">
            {backingActive || (backingReleasing && backingWave) ? (
              <SungVoice line={backing} end={backing.endMs} playback={playback} animateLetters={backingWave} />
            ) : (
              restingVoice(backing, backingWave)
            )}
          </span>
        </motion.span>
      )}
    </button>
  )
})

function isBackingActive(bg: Backing | null | undefined, ms: number) {
  return !!bg?.text && bg.startMs <= ms && ms < bg.endMs
}

function isBackingReleasing(bg: Backing | null | undefined, ms: number, releaseStart: number) {
  return !!bg?.text && releaseStart < bg.endMs && bg.endMs <= ms
}

function restingVoice(line: LyricLine, animateLetters: boolean) {
  if (!animateLetters) return line.words.length ? line.text : <span className="inline-block">{line.text}</span>
  return line.text.split(/(\s+)/u).map((part, index) => (part.trim() ? wordBox(index, part) : part))
}

function SungVoice({
  line,
  end,
  playback,
  animateLetters,
}: {
  line: LyricLine
  end: number
  playback: MotionValue<number>
  animateLetters: boolean
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const wave = useMemo(
    () => animateLetters ? letterWave(line, end) : undefined,
    [animateLetters, line, end],
  )

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const sustained = wave?.accents.length ? element.querySelectorAll<HTMLElement>('.lyric-sustained') : null
    const words = !wave && line.words.length ? element.querySelectorAll<HTMLElement>('[data-start]') : null
    let last = -2
    const paint = (ms: number) => {
      if (wave) {
        element.style.setProperty('--lyric-time-ms', String(ms))
        if (sustained) {
          for (const [index, { start, end }] of wave.accents.entries()) {
            const progress = 1 - Math.abs(2 * lyricProgress(ms, start, end) - 1)
            const accent = progress * progress * (3 - 2 * progress)
            sustained.item(index).style.setProperty('--lyric-accent', String(accent))
          }
        }
      } else if (words) {
        const at = indexAt(line.words, ms)
        if (at === last) return
        last = at
        words.forEach((word, index) => word.toggleAttribute('data-sung', index <= at))
      } else {
        const progress = lyricProgress(ms, line.startMs, end)
        element.style.setProperty('--fill', String(progress))
      }
    }
    paint(playback.get())
    return playback.on('change', paint)
  }, [playback, wave, line, end])

  if (wave) return <span ref={ref} data-letter-wave style={waveStyle}>{wave.content}</span>
  if (!line.words.length) {
    return <span ref={ref} className="inline-block" style={verticalFill}>{line.text}</span>
  }
  return (
    <span ref={ref}>
      {line.words.map((word, at) => (
        <span
          key={at}
          data-start={word.startMs}
          className="text-foreground/45 transition-colors duration-150 data-sung:text-foreground"
        >
          {word.text}
        </span>
      ))}
    </span>
  )
}

/** Both states measure the same unbroken word, even across hyphens and syllable timestamps. */
function wordBox(key: number, text: string, letters?: ReactNode[]) {
  return (
    <span key={key} className="relative inline-block whitespace-nowrap">
      {letters ? (
        <>
          <span className="invisible">{text}</span>
          <span className="absolute inset-0">{letters}</span>
        </>
      ) : text}
    </span>
  )
}

function letterWave(line: LyricLine, endMs: number) {
  const groups: LyricLine['words'] = []
  for (const word of line.words) {
    const previous = groups.at(-1)
    if (previous?.startMs === word.startMs) previous.text += word.text
    else groups.push({ ...word })
  }

  // Keep the wave continuous across timing changes and allow wrapping only between words.
  const content: ReactNode[] = []
  const accents: { start: number; end: number }[] = []
  let word: ReactNode[] = []
  let wordText = ''
  function flushWord() {
    if (!word.length) return
    content.push(wordBox(content.length, wordText, word))
    word = []
    wordText = ''
  }

  for (const [group, { startMs, text }] of groups.entries()) {
    const parts = text.split(/(\s+)/u).map((part) => ({
      text: part,
      letters: part.trim() ? Array.from(lyricGraphemes.segment(part)) : [],
    }))
    const count = parts.reduce((total, part) => total + part.letters.length, 0)
    const end = groups[group + 1]?.startMs ?? endMs
    const step = Math.max(end - startMs, 0) / Math.max(count, 1)
    let wordStart = startMs
    for (const part of parts) {
      if (!part.text) continue
      if (!part.letters.length) {
        flushWord()
        content.push(part.text)
        continue
      }
      const duration = part.letters.length * step
      const start = wordStart
      wordStart += duration
      wordText += part.text
      if (duration < letterWaveThresholdMs) {
        word.push(
          <span
            key={word.length}
            className="lyric-word"
            style={{
              backgroundImage: wordFill.backgroundImage,
              backgroundClip: wordFill.backgroundClip,
              color: wordFill.color,
              '--lyric-start-ms': start,
              '--lyric-duration-ms': duration,
            } as CSSProperties}
          >
            {part.text}
          </span>,
        )
        continue
      }
      accents.push({ start, end: start + duration })
      const tail = Math.max(3 * step, 0.85 * duration)
      const release = Math.min(maxLetterReleaseMs, Math.max(600, step * 3))
      word.push(
        <span key={word.length} className="lyric-sustained">
          {part.letters.map(({ segment }, index) => (
            <span
              key={index}
              className="lyric-letter"
              style={{
                '--lyric-start-ms': start + index * step,
                '--lyric-duration-ms': step,
                '--lyric-release-ms': release,
                '--lyric-drop-ms': release * 0.8,
                '--lyric-shrink-delay-ms': release * 0.15,
                '--lyric-tail-ms': tail,
                '--lyric-end-ms': start + duration,
              } as CSSProperties}
            >
              {segment}
            </span>
          ))}
        </span>,
      )
    }
  }
  flushWord()
  return { content, accents }
}

function LyricsActions({ track }: { track: Track }) {
  const { lyrics, shown, lrclib, available, selected } = useShownLyrics(track.id)
  const song = lyrics.data
  if (!song || !hasText(shown)) return null
  const versions = song.versions.filter((_, i) => available.includes(i))
  return (
    <div className="flex items-center gap-1">
      {versions.length + Number(!!lrclib) > 1 && (
        <VersionPicker
          className="h-7 w-28 text-xs font-normal"
          versions={versions}
          selected={available.indexOf(selected)}
          extra={lrclib ? 'LRCLIB' : undefined}
          onSelect={(index) => useChoice.setState({ track: track.id, index: available[index] ?? -1 })}
        />
      )}
      <div className="grid auto-cols-fr grid-flow-col gap-1">
        <CopyLyrics text={shown.text} />
        {lrclib && (shown === lrclib ? <SaveLyrics key={track.id} track={track} song={song} lyrics={lrclib} /> : <span aria-hidden />)}
      </div>
    </div>
  )
}

function SaveLyrics({ track, song, lyrics }: { track: Track; song: SongLyrics; lyrics: TextLyrics }) {
  const [open, setOpen] = useState(false)
  const [target, setTarget] = useState(-1)
  const [value, setValue] = useState(emptyVersion)
  const choose = (index: number) => {
    setTarget(index)
    setValue(song.versions[index] ?? emptyVersion)
  }
  const save = useMutation({
    ...mutations.saveLyrics(),
    onSuccess: () => {
      setOpen(false)
      useChoice.setState({ track: null, index: 0 })
    },
  })
  const version = { ...value, text: lyrics.text }
  const replacing = target >= 0
  const versions = replacing ? song.versions.with(target, version) : [...song.versions, version]
  const duplicate = song.id3Lyrics && duplicateLyrics(versions)
  return (
    <>
      <StageButton label="Save to the song file" onClick={() => {
        choose(!song.id3Lyrics && song.versions.length ? 0 : -1)
        setOpen(true)
      }}>
        <SaveIcon />
      </StageButton>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader heading="Save lyrics" />
          <DialogBody className="gap-3">
            {song.id3Lyrics && <>
              {song.versions.length > 0 && (
                <VersionPicker versions={song.versions} selected={target} extra="Add as new" onSelect={choose} />
              )}
              <VersionFields artist={track.artists[0]?.name ?? ''} id={track.id} value={value} onChange={setValue} />
              {duplicate && <DuplicateWarning />}
            </>}
            {!song.id3Lyrics && !replacing && (
              <p>Save lyrics from LRCLIB to the file for <strong>{track.title}</strong>?</p>
            )}
            {replacing && <p>The lyrics in the file of <strong>{track.title}</strong> are replaced with the ones from LRCLIB.</p>}
          </DialogBody>
          <DialogFooter cancel>
            <Button variant="light" disabled={duplicate || save.isPending}
              onClick={() => save.mutate({ id: track.id, expected: song.versions, versions })}>
              {replacing ? 'Overwrite' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Copies the lyrics as they are kept, with their time stamps when timed, and shows a check mark for a moment after. */
function CopyLyrics({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <StageButton
      label={copied ? 'Copied' : 'Copy lyrics'}
      onClick={() =>
        void writeText(text).then(
          () => setCopied(true),
          (error: unknown) => reportError(error, errorContext.lyrics),
        )
      }
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </StageButton>
  )
}

function Credit({ origin }: { origin: LyricsOrigin }) {
  if (origin.kind !== 'lrclib') return null
  return <p className="pt-8 pb-6 text-xs text-foreground/50">Lyrics from LRCLIB</p>
}

function Message({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <p className="flex w-full items-center justify-center gap-2 pb-12 text-center text-sm text-foreground/70 [&_svg]:size-4 [&_svg]:shrink-0">
      {icon}
      {children}
    </p>
  )
}
