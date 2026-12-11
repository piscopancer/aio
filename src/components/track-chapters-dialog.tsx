import { useMutation, useQuery } from '@tanstack/react-query'
import {
  ClockIcon,
  LetterTextIcon,
  LoaderCircleIcon,
  PlayIcon,
  PlusIcon,
  StepBackIcon,
  StepForwardIcon,
  Trash2Icon,
} from 'lucide-react'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Track, TrackChapter } from '@/bindings'
import { Cover } from '@/components/cover'
import { PreviewIcon } from '@/components/found-song-row'
import { Hint } from '@/components/hint'
import { Marquee } from '@/components/marquee'
import { VolumeControl } from '@/components/player-bar'
import { SeekBar } from '@/components/seek-bar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { chapterTimePattern, parseChapterTime } from '@/lib/chapters'
import { reportError } from '@/lib/errors'
import { MS_PER_SECOND, formatClock } from '@/lib/format'
import { commands, unwrap } from '@/lib/ipc'
import { SEEK_STEP_SECONDS } from '@/lib/player'
import {
  beginChapterPreview,
  pausePreview,
  playChapterPreview,
  seekPreview,
  stopChapterPreview,
  usePreview,
} from '@/lib/preview'
import { queries, queryClient } from '@/lib/query'
import { useShortcutOverride } from '@/lib/shortcuts'

type ChapterDraft = {
  key: number
  time: string
  title: TrackChapter['title']
  originalStartMs: TrackChapter['startMs'] | null
}
const timestamp = new RegExp(`^${chapterTimePattern}$`)

const chapterStart = (row: ChapterDraft) => row.originalStartMs ?? parseChapterTime(row.time)

function wholeSecond(position: TrackChapter['startMs'], duration: Track['durationMs']) {
  return Math.floor(Math.max(0, Math.min(position, duration - 1)) / MS_PER_SECOND) * MS_PER_SECOND
}

function isChapterPreview(state: ReturnType<typeof usePreview.getState>, id: Track['id']) {
  return state.selection?.source === 'chapters' && state.selection.trackId === id
}

export function TrackChaptersDialog({ track, onClose }: { track: Track; onClose: () => void }) {
  const [cursor, setCursor] = useState(0)
  const chapterQuery = queries.trackChapters(track.id)
  const {
    data: chapters,
    error,
    isFetching,
    isFetchedAfterMount,
  } = useQuery({
    ...chapterQuery,
    refetchOnMount: 'always',
  })
  const loading = isFetching && !isFetchedAfterMount
  useEffect(() => {
    if (error !== null && !loading) reportError(error)
  }, [error, loading])
  useEffect(() => beginChapterPreview(track.id), [track.id])
  const save = useMutation({
    mutationFn: async (entries: TrackChapter[]) => {
      await stopChapterPreview(track.id)
      return unwrap(commands.editTrackChapters(track.id, entries))
    },
    onSuccess: async (_, entries) => {
      await queryClient.cancelQueries(chapterQuery)
      queryClient.setQueryData(chapterQuery.queryKey, entries)
      void queryClient.invalidateQueries(queries.trackFileInfo(track.id))
      onClose()
    },
  })

  function togglePlayback() {
    const preview = usePreview.getState()
    if (isChapterPreview(preview, track.id)) {
      if (preview.status === 'paused') void playChapterPreview(track.id, preview.positionMs)
      else pausePreview()
      return
    }
    void playChapterPreview(track.id, cursor)
  }

  useShortcutOverride('togglePlayback', togglePlayback, () => chapters != null && !loading && !save.isPending)

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose()
      }}
    >
      <DialogContent aria-describedby={undefined} className="h-[44rem] w-[calc(100%-2rem)] max-w-5xl">
        <DialogHeader>
          <DialogTitle>Edit chapters</DialogTitle>
        </DialogHeader>
        {chapters != null && !loading ? (
          <ChapterForm
            track={track}
            chapters={chapters}
            saving={save.isPending}
            cursor={cursor}
            onSeekIdle={setCursor}
            onTogglePlayback={togglePlayback}
            onClose={onClose}
            onSave={(entries) => save.mutate(entries)}
          />
        ) : (
          <>
            <DialogBody>
              {loading && (
                <LoaderCircleIcon className="size-4 animate-spin" role="status" aria-label="Reading chapters" />
              )}
            </DialogBody>
            <DialogFooter>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function ChapterForm({
  track,
  chapters,
  onClose,
  onSave,
  saving,
  cursor,
  onSeekIdle,
  onTogglePlayback,
}: {
  track: Track
  chapters: readonly TrackChapter[]
  onClose: () => void
  onSave: (chapters: TrackChapter[]) => void
  saving: boolean
  cursor: TrackChapter['startMs']
  onSeekIdle: (position: TrackChapter['startMs']) => void
  onTogglePlayback: () => void
}) {
  const { id: trackId, durationMs: duration } = track
  const [rows, setRows] = useState<ChapterDraft[]>(() =>
    chapters.map(({ startMs, title }, key) => ({ key, time: formatClock(startMs), title, originalStartMs: startMs })),
  )
  const nextKey = useRef(chapters.length)
  const [hoveredChapter, setHoveredChapter] = useState<ChapterDraft['key'] | null>(null)

  function currentPosition() {
    const state = usePreview.getState()
    return isChapterPreview(state, trackId) ? state.positionMs : cursor
  }

  function update(key: ChapterDraft['key'], fields: Partial<Pick<ChapterDraft, 'time' | 'title'>>) {
    setRows((current) =>
      current.map((row) => {
        if (row.key !== key) return row
        const originalStartMs = fields.time === undefined || fields.time === row.time ? row.originalStartMs : null
        return { ...row, ...fields, originalStartMs }
      }),
    )
  }

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        if (saving) return
        const invalidInput = event.currentTarget.querySelector<HTMLInputElement>('input:invalid')
        if (invalidInput !== null) {
          invalidInput.focus()
          toast.error(invalidInput.validationMessage)
          return
        }
        onSeekIdle(currentPosition())
        onSave(
          rows
            .map((row) => ({ startMs: chapterStart(row), title: row.title.trim() }))
            .sort((a, b) => a.startMs - b.startMs),
        )
      }}
    >
      <DialogBody className="gap-3">
        <div className="grid grid-cols-[2rem_2rem_10.5rem_minmax(0,1fr)_2.5rem] items-center gap-2">
          {rows.map((row, index) => (
            <div
              key={row.key}
              data-highlighted={hoveredChapter === row.key || undefined}
              className="relative isolate col-span-full grid grid-cols-subgrid items-center before:pointer-events-none before:absolute before:-inset-x-2 before:-inset-y-0.5 before:-z-10 before:rounded-lg data-highlighted:before:bg-foreground/5"
            >
              <ChapterFields
                row={row}
                number={index + 1}
                duration={duration}
                disabled={saving}
                onChange={(fields) => update(row.key, fields)}
                onPlay={(start) => {
                  if (isChapterPreview(usePreview.getState(), trackId)) seekPreview(start)
                  void playChapterPreview(trackId, start)
                }}
                onRemove={() => setRows((current) => current.filter(({ key }) => key !== row.key))}
              />
            </div>
          ))}
          <Button
            type="button"
            variant="secondary"
            className="col-span-full justify-self-center"
            disabled={saving}
            onClick={() => {
              const key = nextKey.current++
              const position = wholeSecond(currentPosition(), duration)
              const row = { key, time: formatClock(position), title: '', originalStartMs: null }
              setRows((current) => {
                const next = current.findIndex((entry) => timestamp.test(entry.time) && chapterStart(entry) > position)
                return next === -1 ? [...current, row] : [...current.slice(0, next), row, ...current.slice(next)]
              })
            }}
          >
            <PlusIcon /> Add chapter
          </Button>
        </div>
      </DialogBody>
      <ChapterPreview
        track={track}
        rows={rows}
        cursor={cursor}
        onSeekIdle={onSeekIdle}
        onTogglePlayback={onTogglePlayback}
        onMoveChapter={(key, position) => update(key, { time: formatClock(position) })}
        onHoverChapter={setHoveredChapter}
        disabled={saving}
      />
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving}>
          {saving && <LoaderCircleIcon className="animate-spin" />}
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}

function ChapterPreview({
  track,
  rows,
  cursor,
  onSeekIdle,
  onTogglePlayback,
  onMoveChapter,
  onHoverChapter,
  disabled,
}: {
  track: Track
  rows: readonly ChapterDraft[]
  cursor: TrackChapter['startMs']
  onSeekIdle: (position: TrackChapter['startMs']) => void
  onTogglePlayback: () => void
  onMoveChapter: (key: ChapterDraft['key'], position: TrackChapter['startMs']) => void
  onHoverChapter: (key: ChapterDraft['key'] | null) => void
  disabled: boolean
}) {
  const { id: trackId, durationMs: duration } = track
  const playRequested = usePreview((state) => isChapterPreview(state, trackId) && state.status !== 'paused')
  const position = usePreview((state) => (isChapterPreview(state, trackId) ? state.positionMs : cursor))
  const seek = useCallback(
    (position: TrackChapter['startMs']) => {
      const state = usePreview.getState()
      if (isChapterPreview(state, trackId)) seekPreview(position)
      else onSeekIdle(position)
    },
    [onSeekIdle, trackId],
  )

  function skip(direction: -1 | 1) {
    seek(Math.min(duration, Math.max(0, position + direction * SEEK_STEP_SECONDS * MS_PER_SECOND)))
  }

  return (
    <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 border-t bg-background px-6 pt-3 pb-8">
      <div className="flex min-w-0 items-center gap-3">
        <Cover src={track.cover} kind="track" className="size-14 shrink-0" />
        <div className="flex min-w-0 flex-col">
          <Marquee play="always" className="text-sm font-medium">
            {track.title}
          </Marquee>
          <Marquee play="always" className="text-xs text-muted-foreground">
            {track.artists.map(({ name }) => name).join(', ')}
          </Marquee>
        </div>
      </div>
      <div data-slot="transport-controls" className="flex items-center">
        <Hint label={`Back ${SEEK_STEP_SECONDS} seconds`}>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={`Back ${SEEK_STEP_SECONDS} seconds`}
            disabled={disabled || duration === 0}
            onClick={() => skip(-1)}
          >
            <StepBackIcon />
          </Button>
        </Hint>
        <Hint label={playRequested ? 'Pause' : 'Play'}>
          <Button
            type="button"
            size="icon"
            variant="light"
            aria-label={playRequested ? 'Pause' : 'Play'}
            disabled={disabled}
            onClick={onTogglePlayback}
          >
            <PreviewIcon status={playRequested ? 'playing' : 'paused'} />
          </Button>
        </Hint>
        <Hint label={`Forward ${SEEK_STEP_SECONDS} seconds`}>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={`Forward ${SEEK_STEP_SECONDS} seconds`}
            disabled={disabled || duration === 0}
            onClick={() => skip(1)}
          >
            <StepForwardIcon />
          </Button>
        </Hint>
      </div>
      <div className="justify-self-end">
        <VolumeControl showShortcut={false} />
      </div>
      <SeekBar
        aria-label="Preview position"
        className="col-span-full [&_[data-slot=slider-thumb]]:z-30"
        disabled={disabled || duration === 0}
        durationMs={duration}
        positionMs={Math.min(Math.round(position), duration)}
        onSeek={seek}
      >
        <div className="pointer-events-none absolute inset-x-0 top-full h-5">
          {rows.map((row, index) => {
            if (!timestamp.test(row.time)) return null
            const start = chapterStart(row)
            if (start >= duration) return null
            return (
              <ChapterMarker
                key={row.key}
                row={row}
                number={index + 1}
                start={start}
                duration={duration}
                disabled={disabled}
                onSeek={seek}
                onMove={onMoveChapter}
                onHover={(hovering) => onHoverChapter(hovering ? row.key : null)}
              />
            )
          })}
        </div>
      </SeekBar>
    </div>
  )
}

function ChapterMarker({
  row,
  number,
  start,
  duration,
  disabled,
  onSeek,
  onMove,
  onHover,
}: {
  row: ChapterDraft
  number: ChapterDraft['key']
  start: TrackChapter['startMs']
  duration: Track['durationMs']
  disabled: boolean
  onSeek: typeof seekPreview
  onMove: (key: ChapterDraft['key'], position: TrackChapter['startMs']) => void
  onHover: (hovering: boolean) => void
}) {
  const gesture = useRef<{ id: PointerEvent['pointerId']; x: PointerEvent['clientX']; width: number } | null>(null)
  const skipClick = useRef(false)
  const [draft, setDraft] = useState<TrackChapter['startMs'] | null>(null)
  const [hoverHint, setHoverHint] = useState(false)
  const position = draft ?? start

  function dragPosition(distance: PointerEvent['clientX'], width: number) {
    const next = start + (distance / width) * duration
    return wholeSecond(next + MS_PER_SECOND / 2, duration)
  }

  return (
    <Tooltip open={draft !== null || hoverHint} onOpenChange={setHoverHint}>
      <TooltipTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`${number}. ${row.title || 'Chapter'} (${formatClock(position)})`}
          className="pointer-events-auto absolute -top-0.5 z-10 grid size-5 -translate-x-1/2 cursor-grab touch-none place-items-center rounded-full bg-secondary text-[10px] font-medium text-foreground tabular-nums select-none before:pointer-events-none before:absolute before:bottom-full before:h-2 before:w-1 before:bg-inherit hover:z-20 hover:bg-accent focus-visible:z-20 focus-visible:ring-1 active:z-20 active:cursor-grabbing"
          style={{ left: `${(100 * position) / duration}%` }}
          onPointerEnter={() => onHover(true)}
          onPointerLeave={() => onHover(false)}
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return
            const width = event.currentTarget.parentElement?.getBoundingClientRect().width
            if (!width) return
            skipClick.current = false
            gesture.current = { id: event.pointerId, x: event.clientX, width }
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => {
            const drag = gesture.current
            if (drag?.id !== event.pointerId) return
            const distance = event.clientX - drag.x
            if (!skipClick.current && Math.abs(distance) < 3) return
            skipClick.current = true
            setDraft(dragPosition(distance, drag.width))
          }}
          onPointerUp={(event) => {
            const drag = gesture.current
            if (drag?.id === event.pointerId && skipClick.current) {
              onMove(row.key, dragPosition(event.clientX - drag.x, drag.width))
            }
          }}
          onLostPointerCapture={() => {
            gesture.current = null
            setDraft(null)
          }}
          onClick={(event) => {
            if (!skipClick.current || event.detail === 0) onSeek(start)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            const step = event.key === 'ArrowLeft' ? -MS_PER_SECOND : MS_PER_SECOND
            onMove(row.key, wholeSecond(start + step, duration))
          }}
        >
          {number}
        </button>
      </TooltipTrigger>
      <TooltipContent updatePositionStrategy="always" className="text-center">
        {draft === null && row.title && <span className="block">{row.title}</span>}
        <span className="block text-muted-foreground tabular-nums">{formatClock(position)}</span>
      </TooltipContent>
    </Tooltip>
  )
}

function ChapterFields({
  row,
  number,
  duration,
  disabled,
  onChange,
  onPlay,
  onRemove,
}: {
  row: ChapterDraft
  number: ChapterDraft['key']
  duration: Track['durationMs']
  disabled: boolean
  onChange: (fields: Partial<Pick<ChapterDraft, 'time' | 'title'>>) => void
  onPlay: typeof seekPreview
  onRemove: () => void
}) {
  const timeInput = useRef<HTMLInputElement | null>(null)
  const start = chapterStart(row)
  const validTime = timestamp.test(row.time) && start < duration
  const canAdjustTime = !disabled && validTime
  const fill = validTime ? (start / duration) * 100 : 0
  const earlier = wholeSecond(start - MS_PER_SECOND, duration)
  const later = wholeSecond(start + MS_PER_SECOND, duration)
  const canDecrease = canAdjustTime && earlier < start
  const canIncrease = canAdjustTime && later > start

  function adjustTime(direction: 'earlier' | 'later') {
    if (direction === 'earlier' && canDecrease) onChange({ time: formatClock(earlier) })
    if (direction === 'later' && canIncrease) onChange({ time: formatClock(later) })
  }

  const adjustWithWheel = useEffectEvent((event: WheelEvent, input: HTMLInputElement) => {
    if (!input.matches(':focus') || !canAdjustTime || event.deltaY === 0 || event.ctrlKey) return
    event.preventDefault()
    adjustTime(event.deltaY < 0 ? 'later' : 'earlier')
  })

  useEffect(() => {
    const input = timeInput.current
    if (input === null) return
    const onWheel = (event: WheelEvent) => adjustWithWheel(event, input)
    input.addEventListener('wheel', onWheel, { passive: false })
    return () => input.removeEventListener('wheel', onWheel)
  }, [])

  return (
    <>
      <span className="text-center text-sm text-muted-foreground tabular-nums">{number}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="hover:bg-foreground/10"
        aria-label={`Play from chapter ${number}`}
        disabled={!canAdjustTime}
        onClick={() => onPlay(start)}
      >
        <PlayIcon className="fill-current" />
      </Button>
      <div className="relative min-w-0">
        <ClockIcon
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          ref={(input) => {
            timeInput.current = input
            input?.setCustomValidity(start >= duration ? 'Each chapter must start before the end of the song.' : '')
          }}
          aria-label={`Time for chapter ${number}`}
          className="pr-18 pl-9 tabular-nums"
          style={{
            backgroundImage: `linear-gradient(to right, color-mix(in oklab, var(--foreground) 9%, transparent) ${fill}%, transparent ${fill}%)`,
            backgroundOrigin: 'border-box',
            backgroundRepeat: 'no-repeat',
          }}
          placeholder="0:00"
          pattern={chapterTimePattern}
          disabled={disabled}
          required
          value={row.time}
          onChange={(event) => {
            const text = event.currentTarget.value.trimStart()
            onChange({ time: /^[-−]/.test(text) ? formatClock(0) : text.replace(/[^0-9:]/g, '') })
          }}
        />
        <div className="absolute inset-y-0 right-1 flex items-center">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="rounded-sm hover:bg-foreground/10"
            aria-label={`Subtract one second from chapter ${number}`}
            disabled={!canDecrease}
            onClick={() => adjustTime('earlier')}
          >
            <StepBackIcon />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="rounded-sm hover:bg-foreground/10"
            aria-label={`Add one second to chapter ${number}`}
            disabled={!canIncrease}
            onClick={() => adjustTime('later')}
          >
            <StepForwardIcon />
          </Button>
        </div>
      </div>
      <div className="relative min-w-0">
        <LetterTextIcon
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          aria-label={`Name for chapter ${number}`}
          className="pl-9"
          placeholder={`Chapter ${number}`}
          disabled={disabled}
          value={row.title}
          onChange={(event) => onChange({ title: event.target.value })}
        />
      </div>
      <Hint label="Remove chapter">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Remove chapter ${number}`}
          disabled={disabled}
          onClick={onRemove}
        >
          <Trash2Icon />
        </Button>
      </Hint>
    </>
  )
}
