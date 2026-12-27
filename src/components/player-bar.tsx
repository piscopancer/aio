import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ListMusicIcon,
  ListVideoIcon,
  MicVocalIcon,
  PauseIcon,
  PencilIcon,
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
  XIcon,
} from 'lucide-react'
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from 'react'
import { type OnlineSong, type Track, type TrackChapter, VOLUME_MAX } from '@/bindings'
import { ArtistLinks } from '@/components/artist-menu'
import { ChapterList, chapterPopoverProps } from '@/components/chapter-list'
import { credit, webCoverSource } from '@/lib/format'
import { Cover, SourceCover } from '@/components/cover'
import { HintIconButton } from '@/components/hint-icon-button'
import { JumpToTrackButton } from '@/components/jump-to-track-button'
import { Marquee } from '@/components/marquee'
import { PlayerTrackText } from '@/components/player-track-text'
import { PlayerSlider, useSliderDraft } from '@/components/player-slider'
import { SeekBar } from '@/components/seek-bar'
import { TrackChaptersDialog } from '@/components/track-chapters-dialog'
import { PlayingOnlineMenu } from '@/components/online-playback'
import { EditChaptersMenuItem, TrackMenu } from '@/components/track-menu'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { dialogCloseButtonStyle, useOpenDialogAfterClose } from '@/components/ui/dialog'
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { supportsChapters } from '@/lib/chapters'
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
import { queries } from '@/lib/query'
import { cn } from '@/lib/utils'

type PlayerBarProps = { onJumpOnline?: ((song: OnlineSong) => void) | undefined }

/** Bottom bar: the current track, transport controls with the seek bar, then queue and volume. */
export function PlayerBar({ onJumpOnline }: PlayerBarProps) {
  const inDownloads = onJumpOnline !== undefined
  const hasTrack = usePlayer((state) => currentItem(state) !== undefined)
  if (inDownloads && !hasTrack) return null
  return (
    <footer
      className={cn(
        'grid h-22 grid-cols-[minmax(11rem,30%)_minmax(0,40%)_minmax(11rem,30%)] items-center px-2',
        inDownloads && '-mb-2 shrink-0',
      )}
    >
      <NowPlaying onJumpOnline={onJumpOnline} />
      <Transport className="gap-2 pt-1.5" showChapters={!inDownloads} inDownloads={inDownloads} />
      <div className="flex items-center justify-end gap-2 pr-2">
        {!inDownloads && (
          <>
            <PanelToggle panel="lyrics" label="Lyrics" keys={LYRICS_KEYS}>
              <MicVocalIcon />
            </PanelToggle>
            <PanelToggle panel="queue" label="Queue">
              <ListMusicIcon />
            </PanelToggle>
          </>
        )}
        <VolumeControl />
      </div>
    </footer>
  )
}

/** Current track; right-click opens the track menu, or the artist menu over the artist name, and the button beside it
 * shows the track in the list it plays from. */
function NowPlaying({ onJumpOnline }: PlayerBarProps) {
  const track = usePlayer((state) => currentItem(state)?.track)
  const locatePlaying = useLocatePlaying(onJumpOnline)
  // songs added to the queue while nothing played have no view of their own; the library is theirs
  const context = usePlayer((state) => state.context) ?? songsContext
  if (track === undefined) return <div />
  const content = (
    <div className="flex max-w-full min-w-0 items-center gap-3 justify-self-start pr-6">
      {track.online
        ? <SourceCover source={webCoverSource(track.cover)} className="size-14" />
        : <Cover src={track.cover} kind="track" className="size-14" />}
      <PlayerTrackText
        title={
          onJumpOnline || track.albumId === null ? (
            track.title
          ) : (
            <Link to="/albums/$albumId" params={{ albumId: track.albumId }} className="hover:underline">
              {track.title}
            </Link>
          )
        }
        artists={onJumpOnline || track.online ? credit(track.artists) : <ArtistLinks artists={track.artists} play="always" className="text-xs text-muted-foreground" />}
      />
      <JumpToTrackButton
        type="button"
        keys={LOCATE_KEYS}
        onClick={locatePlaying}
      />
    </div>
  )
  if (track.online) return <PlayingOnlineMenu online={track.online}>{content}</PlayingOnlineMenu>
  if (onJumpOnline) return content
  return <TrackMenu track={track} context={context}>{content}</TrackMenu>
}

/** Accent colour plus a dot under the icon, the way toggled player options are shown. */
const toggledClass =
  'text-primary hover:text-primary-hover after:absolute after:bottom-0 after:size-1 after:rounded-full after:bg-current'

/** Shuffle, previous, play or pause, next and repeat, with the seek bar under them. */
export function Transport({
  className,
  showChapters = false,
  inDownloads = false,
}: Pick<ComponentProps<'div'>, 'className'> & { showChapters?: boolean; inDownloads?: boolean }) {
  const hasTrack = usePlayer((state) => state.index !== null)
  const isPlaying = usePlayer((state) => state.isPlaying)
  const shuffle = usePlayer((state) => state.shuffle)
  const repeat = usePlayer((state) => state.repeat)
  const track = usePlayer((state) => currentItem(state)?.track)
  const queueKey = usePlayer((state) => currentItem(state)?.key)
  const chapterId = !inDownloads && track !== undefined && !track.online && supportsChapters(track.path) ? track.id : undefined
  const { data: chapters } = useQuery(queries.trackChapters(chapterId))
  const editableTrack = chapterId !== undefined && track?.presence === 'present' ? track : undefined
  const [chapterTrack, setChapterTrack] = useState<Track | null>(null)
  const editChapters = editableTrack === undefined ? undefined : () => setChapterTrack(editableTrack)
  const RepeatModeIcon = repeat === 'one' ? Repeat1Icon : RepeatIcon
  const PlayPauseIcon = isPlaying ? PauseIcon : PlayIcon

  return (
    <div className={cn('flex flex-col items-center gap-1', className)}>
      <div className={showChapters ? 'grid w-full grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center' : 'contents'}>
        <div data-slot="transport-controls" className="col-start-2 flex items-center">
          {!inDownloads && (
            <HintIconButton
              label={shuffle ? 'Disable shuffle' : 'Enable shuffle'}
              keys={SHUFFLE_KEYS}
              className={cn(shuffle && toggledClass)}
              onClick={() => player.setShuffle(!shuffle)}
            >
              <ShuffleIcon />
            </HintIconButton>
          )}
          <HintIconButton label="Previous" keys={PREVIOUS_KEYS} disabled={!hasTrack} onClick={player.previous}>
            <SkipBackIcon className="fill-current" />
          </HintIconButton>
          <HintIconButton
            label={isPlaying ? 'Pause' : 'Play'}
            keys={PLAY_KEYS}
            variant="light"
            disabled={!hasTrack}
            onClick={player.toggle}
          >
            <PlayPauseIcon className="fill-current" />
          </HintIconButton>
          <HintIconButton label="Next" keys={NEXT_KEYS} disabled={!hasTrack} onClick={player.next}>
            <SkipForwardIcon className="fill-current" />
          </HintIconButton>
          {!inDownloads && (
            <HintIconButton
              label={{ off: 'Enable repeat', all: 'Enable repeat one', one: 'Disable repeat' }[repeat]}
              keys={REPEAT_KEYS}
              className={cn(repeat !== 'off' && toggledClass)}
              onClick={() => player.setRepeat(nextRepeat[repeat])}
            >
              <RepeatModeIcon />
            </HintIconButton>
          )}
        </div>
        {showChapters && editChapters !== undefined && chapters != null && chapters.length > 0 && (
          <PlaybackChaptersPopover key={queueKey} chapters={chapters} onEdit={editChapters} />
        )}
      </div>
      <PlaybackSeekBar inDownloads={inDownloads} key={queueKey} track={track} chapters={chapters} onEdit={editChapters} />
      {chapterTrack !== null && <TrackChaptersDialog track={chapterTrack} onClose={() => setChapterTrack(null)} />}
    </div>
  )
}

const currentChapterSelector = 'button[aria-current="true"]'

function PlaybackChaptersPopover({
  chapters,
  onEdit,
}: {
  chapters: readonly TrackChapter[]
  onEdit: () => void
}) {
  const { openAfterClose, onCloseAutoFocus } = useOpenDialogAfterClose(onEdit)

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Chapters"
          className="col-start-3 justify-self-end hover:bg-foreground/10 data-[state=open]:bg-foreground/10 data-[state=open]:text-foreground lg:mr-10"
        >
          <ListVideoIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        {...chapterPopoverProps}
        alignOffset={-8}
        onOpenAutoFocus={(event) => {
          if (!(event.currentTarget instanceof HTMLElement)) return
          const current = event.currentTarget.querySelector<HTMLButtonElement>(currentChapterSelector)
          if (current === null) return
          event.preventDefault()
          current.focus({ preventScroll: true })
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <PlaybackChapterList chapters={chapters} />
        <div className="flex items-center gap-2">
          <PopoverClose asChild>
            <Button type="button" variant="secondary" size="sm" className="flex-1" onClick={openAfterClose}>
              <PencilIcon /> Edit chapters
            </Button>
          </PopoverClose>
          <PopoverClose asChild>
            <Button type="button" {...dialogCloseButtonStyle} aria-label="Close chapters">
              <XIcon />
            </Button>
          </PopoverClose>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function PlaybackChapterList({ chapters }: { chapters: readonly TrackChapter[] }) {
  const currentChapter = usePlayer((state) => chapters.findLastIndex(({ startMs }) => startMs <= state.positionMs))
  const viewportRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const viewport = viewportRef.current
      const current = viewport?.querySelector<HTMLButtonElement>(currentChapterSelector)
      if (viewport == null || current == null) return
      viewport.scrollTop = current.offsetTop + (current.offsetHeight - viewport.clientHeight) / 2
    })
    return () => cancelAnimationFrame(frame)
  }, [])

  return (
    <ScrollArea
      className="mb-2"
      viewportRef={viewportRef}
      viewportClassName="max-h-[min(16rem,calc(var(--radix-popover-content-available-height)_-_3.5rem))]"
    >
      <ChapterList
        chapters={chapters}
        renderChapter={({ startMs, title }, index, time) => (
          <PopoverClose asChild>
            <button
              type="button"
              aria-current={index === currentChapter ? true : undefined}
              className={cn(
                'group col-span-full grid cursor-pointer grid-cols-subgrid items-start gap-x-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-foreground/10 focus-visible:outline-1 focus-visible:-outline-offset-1',
                index <= currentChapter ? 'text-foreground' : 'text-muted-foreground',
                index === currentChapter && 'bg-foreground/10',
              )}
              onClick={() => player.seek(startMs)}
            >
              {time}
              <Marquee className="min-w-0">{title}</Marquee>
            </button>
          </PopoverClose>
        )}
      />
    </ScrollArea>
  )
}

function PlaybackSeekBar({
  inDownloads,
  track,
  chapters,
  onEdit,
}: {
  inDownloads: boolean
  track: Track | undefined
  chapters: readonly TrackChapter[] | null | undefined
  onEdit: (() => void) | undefined
}) {
  const positionMs = usePlayer((state) => state.positionMs)

  const streamLoading = usePlayer((state) => state.streamLoading)
  const seekBar = (
    <SeekBar
      loading={streamLoading}
      aria-label={inDownloads ? 'Preview position' : 'Seek'}
      disabled={track === undefined || (inDownloads && track.durationMs === 0)}
      durationMs={track?.durationMs}
      chapters={chapters}
      positionMs={positionMs}
      onSeek={player.seek}
      showPlaybackPosition={!inDownloads}
    />
  )

  if (onEdit === undefined) return seekBar

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className="w-full"
          onPointerDownCapture={(event) => {
            if (event.button === 2) event.stopPropagation()
          }}
        >
          {seekBar}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <EditChaptersMenuItem onSelect={onEdit} />
      </ContextMenuContent>
    </ContextMenu>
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
    <HintIconButton
      label={label}
      {...(keys && { keys })}
      className={cn('relative', open && toggledClass)}
      onClick={() => togglePanel(panel)}
    >
      {children}
    </HintIconButton>
  )
}

function volumeIcon(volume: number) {
  if (volume === 0) return VolumeXIcon
  if (volume < VOLUME_MAX / 3) return VolumeIcon
  if (volume < (VOLUME_MAX * 2) / 3) return Volume1Icon
  return Volume2Icon
}

export function VolumeControl({ showShortcut = true }: { showShortcut?: boolean } = {}) {
  const volume = usePlayer((state) => state.volume)
  // muted, the slider keeps the level dimmed, and unmuting goes back to it
  const muted = usePlayer((state) => state.muted)
  const [shown, setDraft, sliding] = useSliderDraft(volume)
  const [hovered, setHovered] = useState(false)
  const Icon = volumeIcon(muted ? 0 : shown)

  return (
    <div className="flex items-center gap-1">
      <HintIconButton
        type="button"
        aria-label={muted ? 'Unmute' : 'Mute'}
        {...(showShortcut && { keys: MUTE_KEYS })}
        onClick={() => player.setMuted(!muted)}
      >
        <Icon />
      </HintIconButton>
      <PlayerSlider
        aria-label="Volume"
        thumbHint={sliding || hovered ? `${shown}%` : null}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        className={cn('w-24', muted && '[&_[data-slot=slider-range]]:opacity-40')}
        max={VOLUME_MAX}
        value={shown}
        onDraftChange={setDraft}
        onApply={player.setVolume}
        applyWhileDragging
      />
    </div>
  )
}
