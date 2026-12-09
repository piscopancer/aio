import { Link } from '@tanstack/react-router'
import {
  ListMusicIcon,
  LocateFixedIcon,
  MicVocalIcon,
  PauseIcon,
  PlayIcon,
  Repeat1Icon,
  RepeatIcon,
  ShuffleIcon,
  SkipBackIcon,
  SkipForwardIcon,
  Volume1Icon,
  Volume2Icon,
  VolumeIcon,
  VolumeXIcon,
} from 'lucide-react'
import { type MotionStyle, motion, useReducedMotion } from 'motion/react'
import { type ComponentProps, type ReactNode, useRef, useState } from 'react'
import { type PlayerState, type Track, VOLUME_MAX } from '@/bindings'
import { ArtistLinks } from '@/components/artist-menu'
import { Cover } from '@/components/cover'
import { Hint } from '@/components/hint'
import { Marquee } from '@/components/marquee'
import { TrackMenu } from '@/components/track-menu'
import { Button } from '@/components/ui/button'
import { Slider } from '@/components/ui/slider'
import { formatClock } from '@/lib/format'
import {
  LOCATE_KEYS,
  LYRICS_KEYS,
  NEXT_KEYS,
  PLAY_KEYS,
  PREVIOUS_KEYS,
  MUTE_KEYS,
  REPEAT_KEYS,
  SHUFFLE_KEYS,
  type SidePanel,
  togglePanel,
  useLayout,
} from '@/lib/layout'
import { useLocatePlaying } from '@/lib/locate'
import { currentItem, nextRepeat, player, songsContext, usePlayer } from '@/lib/player'
import { cn } from '@/lib/utils'

/** Bottom bar: the current track, transport controls with the seek bar, then queue and volume. */
export function PlayerBar() {
  return (
    <footer className="grid h-22 grid-cols-[minmax(11rem,30%)_minmax(0,40%)_minmax(11rem,30%)] items-center px-2">
      <NowPlaying />
      <Transport className="gap-2 pt-1.5" />
      <div className="flex items-center justify-end gap-2 pr-2">
        <PanelToggle panel="lyrics" label="Lyrics" keys={LYRICS_KEYS}>
          <MicVocalIcon />
        </PanelToggle>
        <PanelToggle panel="queue" label="Queue">
          <ListMusicIcon />
        </PanelToggle>
        <VolumeControl />
      </div>
    </footer>
  )
}

/** Current track; right-click opens the track menu, or the artist menu over the artist name, and the button beside it
 * shows the track in the list it plays from. */
function NowPlaying() {
  const track = usePlayer((state) => currentItem(state)?.track)
  const locatePlaying = useLocatePlaying()
  // songs added to the queue while nothing played have no view of their own; the library is theirs
  const context = usePlayer((state) => state.context) ?? songsContext
  if (track === undefined) return <div />
  return (
    <TrackMenu track={track} context={context}>
      <div className="flex max-w-full min-w-0 items-center gap-3 justify-self-start pr-6">
        <Cover src={track.cover} kind="track" className="size-14" />
        <div className="flex min-w-0 flex-col">
          <Marquee play="always" className="text-sm font-medium">
            {track.albumId === null ? (
              track.title
            ) : (
              <Link to="/albums/$albumId" params={{ albumId: track.albumId }} className="hover:underline">
                {track.title}
              </Link>
            )}
          </Marquee>
          <ArtistLinks artists={track.artists} play="always" className="text-xs text-muted-foreground" />
        </div>
        <Hint label="Jump to" keys={LOCATE_KEYS}>
          <Button
            variant="ghost"
            size="icon"
            className="text-subtle-foreground hover:bg-foreground/10"
            onClick={locatePlaying}
          >
            <LocateFixedIcon />
          </Button>
        </Hint>
      </div>
    </TrackMenu>
  )
}

/** Accent colour plus a dot under the icon, the way toggled player options are shown. */
const toggledClass =
  'text-primary hover:text-primary-hover after:absolute after:bottom-0 after:size-1 after:rounded-full after:bg-current'

/** Shuffle, previous, play or pause, next and repeat, with the seek bar under them. */
export function Transport({ className }: Pick<ComponentProps<'div'>, 'className'>) {
  const hasTrack = usePlayer((state) => state.index !== null)
  const isPlaying = usePlayer((state) => state.isPlaying)
  const shuffle = usePlayer((state) => state.shuffle)
  const repeat = usePlayer((state) => state.repeat)
  const RepeatModeIcon = repeat === 'one' ? Repeat1Icon : RepeatIcon
  const PlayPauseIcon = isPlaying ? PauseIcon : PlayIcon

  return (
    <div className={cn('flex flex-col items-center gap-1', className)}>
      <div className="flex items-center gap-4">
        <Hint label={shuffle ? 'Disable shuffle' : 'Enable shuffle'} keys={SHUFFLE_KEYS}>
          <Button
            variant="ghost"
            size="icon"
            className={cn('relative', shuffle && toggledClass)}
            onClick={() => player.setShuffle(!shuffle)}
          >
            <ShuffleIcon />
          </Button>
        </Hint>
        <Hint label="Previous" keys={PREVIOUS_KEYS}>
          <Button variant="ghost" size="icon" disabled={!hasTrack} onClick={player.previous}>
            <SkipBackIcon className="fill-current" />
          </Button>
        </Hint>
        <Hint label={isPlaying ? 'Pause' : 'Play'} keys={PLAY_KEYS}>
          <Button variant="light" size="icon" disabled={!hasTrack} onClick={player.toggle}>
            <PlayPauseIcon className="fill-current" />
          </Button>
        </Hint>
        <Hint label="Next" keys={NEXT_KEYS}>
          <Button variant="ghost" size="icon" disabled={!hasTrack} onClick={player.next}>
            <SkipForwardIcon className="fill-current" />
          </Button>
        </Hint>
        <Hint
          label={{ off: 'Enable repeat', all: 'Enable repeat one', one: 'Disable repeat' }[repeat]}
          keys={REPEAT_KEYS}
        >
          <Button
            variant="ghost"
            size="icon"
            className={cn('relative', repeat !== 'off' && toggledClass)}
            onClick={() => player.setRepeat(nextRepeat[repeat])}
          >
            <RepeatModeIcon />
          </Button>
        </Hint>
      </div>
      <PlaybackSeekBar />
    </div>
  )
}

/** Value shown while the user drags a slider, falling back to the backend value otherwise, and whether a drag is going on. */
function useDraft(value: number) {
  const [draft, setDraft] = useState<number | null>(null)
  return [draft ?? value, setDraft, draft !== null] as const
}

/** Single-thumb slider reporting plain numbers; every slide that moved the value ends with `onSlideEnd`, even one that
 * came back to where it started, which Radix does not commit. */
function ValueSlider({
  value,
  onSlide,
  onSlideEnd,
  ...props
}: Omit<
  ComponentProps<typeof Slider>,
  'value' | 'onChange' | 'onValueChange' | 'onValueCommit' | 'onLostPointerCapture'
> & {
  value: number
  onSlide: (value: number) => void
  onSlideEnd: (value: number) => void
}) {
  // set while the value moved and the slide has not ended yet
  const moved = useRef(false)
  const end = (last: number) => {
    moved.current = false
    onSlideEnd(last)
  }
  return (
    <Slider
      value={[value]}
      onValueChange={([next]) => {
        if (next === undefined) return
        moved.current = true
        onSlide(next)
      }}
      onValueCommit={([next]) => next !== undefined && end(next)}
      // the pointer is let go only after Radix commits, so a slide not ended by then is one it left uncommitted
      onLostPointerCapture={() => moved.current && end(value)}
      {...props}
    />
  )
}

const seekEase = [0.16, 1, 0.3, 1] as const
const seekStyle: MotionStyle & { '--seek-ease': `cubic-bezier(${string})` } = {
  '--seek-ease': `cubic-bezier(${seekEase.join(', ')})`,
}

/** Song position and duration with a seek range and thumb that animate together. */
export function SeekBar({
  'aria-label': label,
  className,
  durationMs,
  positionMs,
  onSeek,
  disabled = durationMs === undefined,
}: Pick<ComponentProps<typeof ValueSlider>, 'aria-label' | 'className' | 'disabled'> & {
  durationMs: Track['durationMs'] | undefined
  positionMs: PlayerState['positionMs']
  onSeek: typeof player.seek
}) {
  const [shown, setDraft, hasDraft] = useDraft(positionMs)
  const [pressed, setPressed] = useState(false)
  const [dragging, setDragging] = useState(false)
  const reducedMotion = useReducedMotion()
  const duration = Math.max(durationMs ?? 0, 1)
  const value = durationMs === undefined ? 0 : shown
  const progress = Math.min(1, Math.max(0, value / duration))
  const seekingByClick = pressed && hasDraft && !dragging
  const animationDuration = seekingByClick ? 0.12 : 0.25
  const clock = 'w-10 shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums'

  return (
    <motion.div
      data-slot="seek-slider"
      data-pressed={pressed || undefined}
      data-dragging={dragging || undefined}
      className={cn('flex w-full items-center gap-2', className)}
      style={seekStyle}
      initial={false}
      animate={{ '--seek-progress': progress }}
      transition={{
        duration: dragging || reducedMotion ? 0 : animationDuration,
        ease: seekingByClick ? seekEase : 'linear',
      }}
      onPointerMoveCapture={(event) => {
        if (pressed && event.target instanceof Element && event.target.hasPointerCapture(event.pointerId)) {
          setDragging(true)
        }
      }}
      onLostPointerCapture={() => {
        setPressed(false)
        setDragging(false)
      }}
    >
      <span className={cn(clock, 'flex justify-end')}>{durationMs === undefined ? '-:--' : formatClock(shown)}</span>
      <ValueSlider
        aria-label={label}
        className="min-w-0 flex-1"
        disabled={disabled}
        max={duration}
        step={1000}
        value={value}
        onPointerDown={(event) => {
          if (!disabled && event.button === 0) setPressed(true)
        }}
        onSlide={setDraft}
        onSlideEnd={(position) => {
          setDraft(null)
          onSeek(position)
        }}
      />
      <span className={clock}>{durationMs === undefined ? '-:--' : formatClock(durationMs)}</span>
    </motion.div>
  )
}

function PlaybackSeekBar() {
  const durationMs = usePlayer((state) => currentItem(state)?.track.durationMs)
  const queueKey = usePlayer((state) => currentItem(state)?.key)
  const positionMs = usePlayer((state) => state.positionMs)

  return (
    <SeekBar
      key={queueKey}
      aria-label="Seek"
      durationMs={durationMs}
      positionMs={positionMs}
      onSeek={(position) => {
        // show the new position at once instead of waiting for the next progress event
        usePlayer.setState({ positionMs: position })
        player.seek(position)
      }}
    />
  )
}

/** Player bar button that opens one of the side panels in place of the other. */
function PanelToggle({
  panel,
  label,
  keys,
  children,
}: {
  panel: SidePanel
  label: string
  keys?: readonly string[]
  children: ReactNode
}) {
  const open = useLayout((state) => state.panel === panel)
  return (
    <Hint label={label} {...(keys && { keys })}>
      <Button
        variant="ghost"
        size="icon"
        className={cn('relative', open && toggledClass)}
        onClick={() => togglePanel(panel)}
      >
        {children}
      </Button>
    </Hint>
  )
}

function volumeIcon(volume: number) {
  if (volume === 0) return VolumeXIcon
  if (volume < VOLUME_MAX / 3) return VolumeIcon
  if (volume < (VOLUME_MAX * 2) / 3) return Volume1Icon
  return Volume2Icon
}

export function VolumeControl() {
  const volume = usePlayer((state) => state.volume)
  // muted, the slider keeps the level dimmed, and unmuting goes back to it
  const muted = usePlayer((state) => state.muted)
  const [shown, setDraft, sliding] = useDraft(volume)
  const [hovered, setHovered] = useState(false)
  const Icon = volumeIcon(muted ? 0 : shown)

  return (
    <div className="flex items-center gap-1">
      <Hint label={muted ? 'Unmute' : 'Mute'} keys={MUTE_KEYS}>
        <Button
          variant="ghost"
          size="icon"
          aria-label={muted ? 'Unmute' : 'Mute'}
          onClick={() => player.setMuted(!muted)}
        >
          <Icon />
        </Button>
      </Hint>
      <ValueSlider
        aria-label="Volume"
        thumbHint={sliding || hovered ? `${shown}%` : null}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        className={cn('w-24', muted && '[&_[data-slot=slider-range]]:opacity-40')}
        max={VOLUME_MAX}
        value={shown}
        onSlide={(level) => {
          setDraft(level)
          player.setVolume(level)
        }}
        onSlideEnd={() => setDraft(null)}
      />
    </div>
  )
}
