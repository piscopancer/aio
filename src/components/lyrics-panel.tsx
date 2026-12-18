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
import { type AnimationPlaybackControls, animate, motion } from 'motion/react'
import {
  type CSSProperties,
  type ComponentProps,
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { LyricsView as FoundLyrics, LyricLine, LyricsOrigin, Track, TrackId } from '@/bindings'
import { ConfirmationDialogContent } from '@/components/confirmation-dialog-content'
import { Cover } from '@/components/cover'
import { CoverGradient } from '@/components/cover-gradient'
import { HintIconButton } from '@/components/hint-icon-button'
import { LyricProgress, paintLyrics } from '@/components/lyric-progress'
import { Marquee } from '@/components/marquee'
import { Transport, VolumeControl } from '@/components/player-bar'
import { TumbleweedMessage } from '@/components/tumbleweed-message'
import { Dialog } from '@/components/ui/dialog'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ScreenReaderStatus } from '@/components/ui/screen-reader-status'
import { TextSkeletonLine } from '@/components/ui/text-skeleton'
import { reportError } from '@/lib/errors'
import { credit } from '@/lib/format'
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
import { type Backing, USER_SCROLL_HOLD_MS, backingByLine, lyricGraphemes } from '@/lib/lrc'
import { currentItem, player, usePlayer } from '@/lib/player'
import { mutations, queries, queryClient } from '@/lib/query'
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

/** The song whose lyrics show as LRCLIB has them rather than as its file holds them, if any. */
const useLrclibChoice = create<{ track: TrackId | null }>()(() => ({ track: null }))

/** The lyrics of a song as its file or LRCLIB gives them, what LRCLIB has when it differs from the file's, and which of the two the panel shows. */
function useShownLyrics(track: TrackId) {
  const lyrics = useQuery(queries.lyrics(track))
  // LRCLIB is asked again only about words the file had before Aio looked
  const fromFile = hasText(lyrics.data) && lyrics.data.origin.kind === 'file'
  const { data } = useQuery({ ...queries.lrclibLyrics(track), enabled: fromFile })
  // a disabled query keeps what it had, which no longer stands once LRCLIB's words are in the file
  const lrclib = (fromFile && data) || null
  const showsLrclib = useLrclibChoice((state) => state.track === track) && lrclib !== null
  return { lyrics, lrclib, shown: showsLrclib ? lrclib : lyrics.data }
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

  return (
    <aside className="relative isolate flex w-105 shrink-0 flex-col overflow-hidden rounded-lg">
      <CoverGradient cover={track?.cover ?? null} />
      <header className="flex items-center justify-between gap-2 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="font-bold">Lyrics</h2>
          {track !== undefined && <LyricsActions track={track} />}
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
    <div onMouseMove={onMouseMove} className={cn('isolate flex overflow-hidden', className)}>
      <CoverGradient cover={track?.cover ?? null} />
      <div
        className={cn(
          'absolute top-3 right-3 z-10 flex items-center gap-2 transition-opacity duration-300',
          !awake && idleControlsClass,
        )}
      >
        {track !== undefined && <LyricsActions track={track} />}
        <ViewButtons view={view} />
      </div>
      <PlayingLyrics track={track} size={size} />
      {/* the cover lies over the scrolling lyrics, so their scroll bar can run along the stage's edge */}
      {showCover && (
        <div className="pointer-events-none absolute inset-0 flex items-center">
          <div className={STAGE_BAND}>
            <div className="pointer-events-auto flex w-2/5 max-w-[55vh] flex-col gap-6" data-lyrics-cover>
              <Cover src={track.cover} kind="track" className="aspect-square size-auto w-full shadow-2xl" />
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

function PlayingLyrics({ track, size }: { track: Track | undefined; size: Size }) {
  return track === undefined ? (
    <LyricsArea size={size}>
      <Message>Nothing is playing</Message>
    </LyricsArea>
  ) : (
    <TrackLyrics key={track.id} track={track} size={size} />
  )
}

function TrackLyrics({ track, size }: { track: Track; size: Size }) {
  const { lyrics, shown: data } = useShownLyrics(track.id)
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
      return (
        <LyricsArea size={size}>
          <TumbleweedMessage wide={size !== 'panel'}>No lyrics found</TumbleweedMessage>
        </LyricsArea>
      )
    case 'instrumental':
      return message(null, '♪ Instrumental ♪')
    case 'plain':
      return (
        <LyricsArea size={size} scrolls>
          <p className={cn(lineText[size], 'py-6 font-bold whitespace-pre-line select-text')}>{data.text}</p>
          <Credit origin={data.origin} />
        </LyricsArea>
      )
    case 'synced':
      // the other version starts afresh, following the song from its own lines
      return <PlayingSyncedLyrics key={data.origin.kind} lyrics={data} duration={track.durationMs} size={size} />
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
const FILLING = {
  backgroundImage:
    'linear-gradient(to bottom, var(--foreground) calc(var(--fill, 0) * 100% - 0.15em), color-mix(in oklab, var(--foreground) 45%, transparent) calc(var(--fill, 0) * 100% + 0.15em))',
  backgroundClip: 'text',
  color: 'transparent',
  filter:
    'drop-shadow(0 0 calc(var(--fill, 0) * 0.3em) color-mix(in oklab, var(--foreground) calc(var(--fill, 0) * 70%), transparent))',
} satisfies CSSProperties

/** Reads the playback position in milliseconds, moved on smoothly between the player's quarter-second reports. */
function usePlaybackClock() {
  const { positionMs, isPlaying } = usePlayer.getState()
  const base = useRef({ positionMs, isPlaying, at: performance.now() })
  useEffect(() => {
    const mark = ({ positionMs, isPlaying }: { positionMs: number; isPlaying: boolean }) => {
      base.current = { positionMs, isPlaying, at: performance.now() }
    }
    mark(usePlayer.getState())
    return usePlayer.subscribe((state, before) => {
      if (state.positionMs !== before.positionMs || state.isPlaying !== before.isPlaying) mark(state)
    })
  }, [])
  return useCallback(() => {
    const { positionMs, isPlaying, at } = base.current
    return isPlaying ? positionMs + performance.now() - at : positionMs
  }, [])
}

function PlayingSyncedLyrics({ lyrics, duration, size }: {
  lyrics: Extract<FoundLyrics, { kind: 'synced' }>
  duration: Track['durationMs']
  size: Size
}) {
  const clock = usePlaybackClock()
  const view = useLayout((state) => state.lyricsView)
  const backing = useMemo(() => backingByLine(lyrics.text, duration), [lyrics.text, duration])
  return (
    <SyncedLyrics
      lines={lyrics.lines}
      backing={backing}
      duration={duration}
      origin={lyrics.origin}
      size={size}
      clock={clock}
      onSeek={seekTo}
      keyboardSeek={(size === 'panel') === (view === 'panel')}
      animateLetters={size === 'panel' || view === 'fullscreen'}
    />
  )
}

export function SyncedLyrics({
  lines,
  backing,
  duration,
  origin,
  size,
  clock,
  onSeek,
  keyboardSeek = false,
  animateLetters = true,
}: {
  lines: LyricLine[]
  backing: (Backing | null)[]
  duration: Track['durationMs']
  origin?: LyricsOrigin
  size: Size
  clock: () => number
  onSeek: (ms: number) => void
  keyboardSeek?: boolean
  animateLetters?: boolean
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const scrolling = useRef<AnimationPlaybackControls | null>(null)
  const userScrolledAt = useRef(-Infinity)
  const [active, setActive] = useState(() => indexAt(lines, clock()))
  const activeEnd = lines[active + 1]?.startMs ?? duration

  const activeLine = lines[active]
  const wave = useMemo(
    () => animateLetters && activeLine?.words.length ? letterWave(activeLine, activeEnd) : undefined,
    [animateLetters, activeLine, activeEnd],
  )

  // Update the current line's highlight directly from playback without rendering on each frame.
  useEffect(() => {
    let frame = 0
    let previousIndex: ReturnType<typeof indexAt> | undefined
    const tick = () => {
      const ms = clock()
      const index = indexAt(lines, ms)
      if (index !== previousIndex) {
        previousIndex = index
        setActive(index)
      }
      const current = scrollRef.current?.querySelector<HTMLElement>(`[data-current][data-index="${index}"]`)
      const line = lines[index]
      if (current && backing[index]) paintLyrics(current, ms)
      const letters = current?.querySelector<HTMLElement>('[data-letter-wave]')
      if (letters && wave) {
        const at = Math.max(0, indexAt(wave.starts, ms))
        const start = wave.starts[at]?.startMs
        const end = wave.starts[at + 1]?.startMs ?? activeEnd
        if (start !== undefined) {
          const step = Math.max(end - start, 1)
          const elapsed = ms - start
          letters.style.setProperty('--lyric-position', String(at + elapsed / step))
          letters.style.setProperty('--lyric-time-ms', String(ms))
        }
      } else {
        for (const word of current?.querySelectorAll<HTMLElement>('[data-start]') ?? [])
          word.toggleAttribute('data-sung', Number(word.dataset['start']) <= ms)
      }
      const filling = current?.querySelector<HTMLElement>('[data-fill]')
      if (filling != null && line !== undefined) {
        // the line is sung until the next one starts, the last one until the song ends
        const end = lines[index + 1]?.startMs ?? duration
        const progress = Math.min(Math.max((ms - line.startMs) / Math.max(end - line.startMs, 1), 0), 1)
        filling.style.setProperty('--fill', String(progress))
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [lines, clock, backing, duration, wave, activeEnd])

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

  // the arrow keys jump to the line before or after the sung one; only the lyrics in front listen, as the panel stays mounted behind the stage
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
      onSeek(line.startMs)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [keyboardSeek, lines, active, onSeek])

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
      <div className="flex flex-col py-[50vh]">
        {lines.map((line, index) => (
          <SungLine
            // the same line can be sung twice, so its place keys it
            key={index}
            line={line}
            onSeek={onSeek}
            backing={backing[index]}
            index={index}
            distance={Math.min(Math.max(index - active, -LOOK_DISTANCE), LOOK_DISTANCE)}
            size={size}
            wave={index === active ? wave : undefined}
          />
        ))}
        {origin && <Credit origin={origin} />}
      </div>
    </LyricsArea>
  )
}

/** A line of timed lyrics, dimmed and blurred by its distance from the sung one; memoized, so a new sung line renders only the lines whose look changes rather than the whole song. */
const SungLine = memo(function SungLine({
  line,
  onSeek,
  backing,
  index,
  distance,
  size,
  wave,
}: {
  line: LyricLine
  onSeek: (ms: number) => void
  backing: Backing | null | undefined
  index: number
  /** Lines from the sung one, cut at `LOOK_DISTANCE` either way, beyond which every line looks the same. */
  distance: number
  size: Size
  wave: ReturnType<typeof letterWave> | undefined
}) {
  const current = distance === 0
  const away = Math.abs(distance)
  return (
    <button
      type="button"
      data-index={index}
      data-current={current || undefined}
      aria-label={wave ? [line.text, backing?.text].filter(Boolean).join(' ') : undefined}
      onClick={() => onSeek(line.startMs)}
      className="group/line w-full cursor-pointer py-2 text-left"
    >
      <motion.span
        initial={false}
        animate={{
          // the lines already sung stay whiter than those still to come, as if the fill had left its trace on them
          opacity: current ? 1 : distance < 0 ? 0.65 : 0.35,
          // the sung line stands about a fifth larger than the rest
          scale: current ? 1 : 0.83,
          filter: `blur(${current ? 0 : away * 0.5}px)`,
        }}
        transition={{ type: 'spring', stiffness: 200, damping: 26 }}
        className={cn(lineText[size], 'block origin-left font-bold group-hover/line:opacity-100!')}
      >
        {line.text === '' ? (
          <span className="tracking-[0.4em]">♪</span>
        ) : line.words.length === 0 ? (
          current ? (
            <span data-fill className="inline-block" style={FILLING}>
              {line.text}
            </span>
          ) : (
            line.text
          )
        ) : wave ? (
          <span data-letter-wave>{wave.content}</span>
        ) : (
          line.words.map((word, at) => (
            <span
              // words repeat within a line, so their place keys them
              key={at}
              data-start={word.startMs}
              className={cn(current && 'text-foreground/45 transition-colors duration-150 data-sung:text-foreground')}
            >
              {word.text}
            </span>
          ))
        )}
        {backing && (
          <span className="mt-1 block text-[0.7em] opacity-75">
            {current ? <LyricProgress line={backing} end={backing.endMs} /> : backing.text}
          </span>
        )}
      </motion.span>
    </button>
  )
})

function letterWave(line: LyricLine, endMs: number) {
  const groups: LyricLine['words'] = []
  for (const word of line.words) {
    const previous = groups.at(-1)
    if (previous?.startMs === word.startMs) previous.text += word.text
    else groups.push({ ...word })
  }

  // Keep the wave continuous across timing changes and allow wrapping only between words.
  const starts: Pick<LyricLine, 'startMs'>[] = []
  const content: ReactNode[] = []
  let word: ReactNode[] = []
  let wordText = ''
  function flushWord() {
    if (!word.length) return
    // Keep the original kerning for layout even when the letters animate independently.
    content.push(
      <span key={content.length} className="relative inline-block whitespace-nowrap">
        <span className="invisible">{wordText}</span>
        <span className="absolute inset-0">{word}</span>
      </span>,
    )
    word = []
    wordText = ''
  }

  for (const [group, { startMs, text }] of groups.entries()) {
    const letters = Array.from(lyricGraphemes.segment(text))
    const count = letters.filter(({ segment }) => segment.trim() !== '').length
    const end = groups[group + 1]?.startMs ?? endMs
    const step = Math.max(end - startMs, 0) / Math.max(count, 1)
    let letter = 0
    for (const { segment } of letters) {
      if (segment.trim() === '') {
        flushWord()
        content.push(segment)
        continue
      }
      const index = starts.length
      const peakMs = startMs + letter * step
      starts.push({ startMs: peakMs })
      letter += 1
      wordText += segment
      word.push(
        <span
          key={index}
          className="lyric-letter"
          style={{
            '--lyric-index': index,
            '--lyric-peak-ms': peakMs,
            '--lyric-letter-ms': step,
          } as CSSProperties}
        >
          {segment}
        </span>,
      )
    }
  }
  flushWord()
  return { starts, content }
}

/** Switches between the file's lyrics and the different ones LRCLIB has, saves LRCLIB's into the file, and copies the lyrics shown. */
function LyricsActions({ track }: { track: Track }) {
  const { lrclib, shown } = useShownLyrics(track.id)
  if (!hasText(shown)) return null
  return (
    <div className="flex items-center gap-1">
      {lrclib !== null && (
        <Tabs
          value={shown === lrclib ? 'lrclib' : 'file'}
          onValueChange={(source) => useLrclibChoice.setState({ track: source === 'lrclib' ? track.id : null })}
        >
          <TabsList className="gap-0.5 rounded-md bg-foreground/10 p-0.5">
            {LYRICS_SOURCES.map(({ value, label }) => (
              <TabsTrigger
                key={value}
                value={value}
                className="rounded-sm px-2 py-0.5 text-xs text-foreground/60 data-[state=active]:bg-foreground/15"
              >
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}
      {shown === lrclib && <SaveLyrics track={track} lyrics={lrclib} />}
      <CopyLyrics text={shown.text} />
    </div>
  )
}

/** The two versions of a song's lyrics the switch moves between. */
const LYRICS_SOURCES = [
  { value: 'file', label: 'File' },
  { value: 'lrclib', label: 'LRCLIB' },
] as const

/** Writes LRCLIB's lyrics into the song file over its own, once the user confirms. */
function SaveLyrics({ track, lyrics }: { track: Track; lyrics: TextLyrics }) {
  const [open, setOpen] = useState(false)
  const save = useMutation({
    ...mutations.saveLyrics(),
    onSuccess: (_, { id }) => {
      // the file now holds these very words, so they stay on screen while the file is read again
      queryClient.setQueryData(queries.lyrics(id).queryKey, lyrics)
      useLrclibChoice.setState({ track: null })
    },
  })
  return (
    <>
      <StageButton label="Save to the song file" onClick={() => setOpen(true)}>
        <SaveIcon />
      </StageButton>
      <Dialog open={open} onOpenChange={setOpen}>
        <ConfirmationDialogContent
          title="Overwrite lyrics?"
          action="Overwrite"
          pending={save.isPending}
          variant="light"
          onConfirm={() => save.mutate({ id: track.id, text: lyrics.text, origin: lyrics.origin })}
        >
          The lyrics in the file of <span className="font-semibold text-foreground">{track.title}</span> are replaced
          with the ones from LRCLIB.
        </ConfirmationDialogContent>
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
          (error: unknown) => reportError(error, 'Copying the lyrics'),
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
