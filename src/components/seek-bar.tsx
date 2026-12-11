import { motion, useReducedMotion } from 'motion/react'
import { type ComponentProps, Fragment, memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PlayerState, Track, TrackChapter } from '@/bindings'
import { PlayerSlider, useSliderDraft } from '@/components/player-slider'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatClock } from '@/lib/format'
import type { player } from '@/lib/player'
import { cn } from '@/lib/utils'

/** Song position and duration with the shared player slider. */
export function SeekBar({
  'aria-label': label,
  className,
  durationMs,
  positionMs,
  onSeek,
  chapters,
  children,
  step = 1000,
  formatPosition = formatClock,
  showPlaybackPosition = false,
  disabled = durationMs === undefined,
}: Pick<ComponentProps<typeof PlayerSlider>, 'aria-label' | 'className' | 'disabled' | 'step' | 'children'> & {
  durationMs: Track['durationMs'] | undefined
  positionMs: PlayerState['positionMs']
  onSeek: typeof player.seek
  chapters?: readonly TrackChapter[] | null | undefined
  formatPosition?: typeof formatClock
  showPlaybackPosition?: boolean
}) {
  const [shown, setDraft, sliding] = useSliderDraft(positionMs)
  const [chapterSnap, setChapterSnap] = useState(false)
  const hasChapters = !!chapters?.length && !disabled
  const positionLabel = durationMs === undefined ? '-:--' : formatPosition(showPlaybackPosition ? positionMs : shown)
  const clock = 'relative w-10 shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums'

  useEffect(() => {
    if (!hasChapters) return

    function syncShift(event: KeyboardEvent) {
      if (event.key === 'Shift') setChapterSnap(event.shiftKey)
    }

    function clearShift() {
      setChapterSnap(false)
    }

    window.addEventListener('keydown', syncShift, true)
    window.addEventListener('keyup', syncShift, true)
    window.addEventListener('blur', clearShift)
    return () => {
      window.removeEventListener('keydown', syncShift, true)
      window.removeEventListener('keyup', syncShift, true)
      window.removeEventListener('blur', clearShift)
    }
  }, [hasChapters])

  return (
    <div data-slot="seek-bar" className={cn('flex w-full items-center gap-2', className)}>
      <span className={cn(clock, 'end-2 flex justify-end', formatPosition !== formatClock && 'w-20')}>
        {positionLabel}
      </span>
      <PlayerSlider
        aria-label={label}
        className="flex-1"
        disabled={disabled}
        max={Math.max(durationMs ?? 0, 1)}
        step={step}
        jumpThreshold={step}
        value={durationMs === undefined ? 0 : shown}
        thumbHint={sliding && !disabled && durationMs !== undefined ? formatPosition(shown) : null}
        onPointerEnter={hasChapters ? (event) => setChapterSnap(event.shiftKey) : undefined}
        onDraftChange={setDraft}
        onApply={onSeek}
        renderMarkers={(seek) =>
          durationMs !== undefined && hasChapters && chapters != null && (
            <ChapterMarkers
              chapters={chapters}
              durationMs={durationMs}
              positionMs={shown}
              snap={chapterSnap}
              onSeek={seek}
            />
          )
        }
      >
        {children}
      </PlayerSlider>
      <span className={cn(clock, 'start-2')}>{durationMs === undefined ? '-:--' : formatClock(durationMs)}</span>
    </div>
  )
}

const chapterHintTransition = { duration: 0.16, ease: 'easeOut' } as const

const ChapterMarkers = memo(function ChapterMarkers({
  chapters,
  durationMs,
  positionMs,
  snap,
  onSeek,
}: {
  chapters: readonly TrackChapter[]
  durationMs: Track['durationMs']
  positionMs: PlayerState['positionMs']
  snap: boolean
  onSeek: typeof player.seek
}) {
  const chapterPress = useRef(false)
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null)
  const reducedMotion = useReducedMotion()
  const toPercent = (timeMs: TrackChapter['startMs']) => `${(100 * timeMs) / durationMs}%`
  const markers = chapters.filter(({ startMs }) => startMs < durationMs)
  const zones = markers.map((chapter, index) => {
    const previous = markers[index - 1]
    const next = markers[index + 1]
    return {
      chapter,
      start: previous ? (previous.startMs + chapter.startMs) / 2 : 0,
      end: next ? (chapter.startMs + next.startMs) / 2 : durationMs,
    }
  })
  const activeIndex = hoveredIndex ?? focusedIndex
  const activeZone = snap && activeIndex !== null ? zones[activeIndex] : undefined

  if (zones.length === 0) return null

  return (
    <div
      className={cn('pointer-events-none absolute inset-0', snap && 'pointer-events-auto cursor-pointer')}
      onPointerLeave={() => setHoveredIndex(null)}
      onPointerDown={(event) => {
        chapterPress.current = event.shiftKey && event.button === 0 && event.isPrimary
        if (!chapterPress.current) return
        // Keep Shift-click from focusing a marker or starting a free seek.
        event.preventDefault()
        event.stopPropagation()
      }}
      onPointerCancel={() => {
        chapterPress.current = false
      }}
      onClick={(event) => {
        const pressed = chapterPress.current
        chapterPress.current = false
        if (!pressed || !event.shiftKey || event.detail === 0) return

        const { left, width } = event.currentTarget.getBoundingClientRect()
        if (width <= 0) return
        const position = ((event.clientX - left) / width) * durationMs
        const zone = zones.find(({ end }) => position < end) ?? zones.at(-1)
        if (zone) onSeek(zone.chapter.startMs)
      }}
    >
      <Tooltip open={activeZone !== undefined}>
        {activeZone && (
          <>
            <TooltipTrigger asChild>
              <motion.span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 w-0"
                initial={false}
                animate={{ left: toPercent((activeZone.start + activeZone.end) / 2) }}
                transition={{ ...chapterHintTransition, duration: reducedMotion ? 0 : 0.13 }}
              />
            </TooltipTrigger>
            <TooltipContent
              aria-label={[activeZone.chapter.title, formatClock(activeZone.chapter.startMs)].filter(Boolean).join(' ')}
              updatePositionStrategy="always"
              className="text-center"
            >
              <AnimatedChapterHint chapter={activeZone.chapter} />
            </TooltipContent>
          </>
        )}
      </Tooltip>
      {zones.map(({ chapter, start, end }, index) => {
        const { startMs, title } = chapter
        const upcoming = startMs > positionMs
        const visible = upcoming || snap
        const time = formatClock(startMs)
        const position = { left: toPercent(startMs) }
        return (
          <Fragment key={`${startMs}-${index}`}>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  data-slot="chapter-marker"
                  data-chapter-snap={snap || undefined}
                  aria-label={title || time}
                  tabIndex={snap ? 0 : -1}
                  className={cn(
                    'pointer-events-auto absolute inset-y-0 z-30 rounded-sm outline-none focus-visible:ring-1',
                    snap ? 'cursor-pointer' : 'w-2 -translate-x-1/2',
                    !visible && 'invisible pointer-events-none',
                  )}
                  style={snap ? { left: toPercent(start), width: toPercent(end - start) } : position}
                  onPointerEnter={(event) => {
                    if (event.pointerType !== 'touch') setHoveredIndex(index)
                  }}
                  onPointerMove={(event) => {
                    if (snap) event.preventDefault()
                  }}
                  onFocus={(event) => {
                    setFocusedIndex(index)
                    if (snap) event.preventDefault()
                  }}
                  onBlur={() => setFocusedIndex(null)}
                  onClick={(event) => {
                    if (event.shiftKey && event.detail === 0) onSeek(startMs)
                  }}
                />
              </TooltipTrigger>
              {!snap && visible && (
                <TooltipContent className="text-center">
                  <ChapterHint chapter={chapter} />
                </TooltipContent>
              )}
            </Tooltip>
            <motion.span
              aria-hidden
              data-slot="chapter-marker-dot"
              initial={false}
              animate={{ opacity: visible ? 1 : 0 }}
              transition={{ duration: reducedMotion ? 0 : 0.1, ease: 'easeInOut' }}
              className={cn(
                'pointer-events-none absolute top-1/2 z-10 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full outline-2 outline-background',
                snap && upcoming && 'bg-subtle-foreground',
              )}
              style={position}
            />
          </Fragment>
        )
      })}
    </div>
  )
})

function AnimatedChapterHint({ chapter }: { chapter: TrackChapter }) {
  const reducedMotion = useReducedMotion()
  const measureRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState<HTMLDivElement['offsetWidth']>()

  useLayoutEffect(() => {
    const element = measureRef.current
    if (!element) return

    const measure = () => setWidth(element.offsetWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [chapter.startMs, chapter.title, reducedMotion])

  if (reducedMotion) return <ChapterHint chapter={chapter} />

  return (
    <motion.div
      aria-hidden
      className="flex justify-center overflow-hidden"
      initial={false}
      animate={{ width: width ?? 'auto' }}
      transition={chapterHintTransition}
    >
      <div ref={measureRef} className="w-max shrink-0">
        <ChapterHint chapter={chapter} />
      </div>
    </motion.div>
  )
}

function ChapterHint({ chapter: { title, startMs } }: { chapter: TrackChapter }) {
  return (
    <>
      {title && <span className="block">{title}</span>}
      <span className="block text-muted-foreground tabular-nums">{formatClock(startMs)}</span>
    </>
  )
}
