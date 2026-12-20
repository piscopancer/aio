import { Fragment } from 'react'
import type { LyricLine } from '@/bindings'
import { lyricProgress } from '@/lib/lrc'
import { cn } from '@/lib/utils'

/** Read the timestamps once per mounted passage and only repaint words that changed. */
export function createLyricPainter(root: Element) {
  const spans = Array.from(root.querySelectorAll<HTMLElement>('[data-lyric-start]'), (span) => ({
    span,
    start: Number(span.dataset['lyricStart']),
    end: Number(span.dataset['lyricEnd']),
    previous: -1,
  }))
  return (ms: number) => {
    for (const item of spans) {
      const progress = lyricProgress(ms, item.start, item.end)
      if (progress === item.previous) continue
      item.previous = progress
      item.span.style.setProperty('--sung', `${progress * 100}%`)
    }
  }
}

export type LyricCursor = number | 'boundary' | null
const boundaryDot = 'inline-flex h-[1.4em] w-5 items-center justify-center align-middle before:size-1 before:rounded-full before:bg-muted-foreground'

export function LyricProgress({
  line,
  end,
  selected,
  cursor,
  onBoundary,
  showBoundaries = false,
}: {
  line: Omit<LyricLine, 'startMs'> & { startMs: number | null }
  end: number
  selected?: number | null | undefined
  cursor?: LyricCursor
  onBoundary?: (index: number) => void
  showBoundaries?: boolean
}) {
  const words = line.words.length > 0
  return (words ? line.words : [line]).map(({ text, startMs }, index) => {
    const word = words ? index : null
    const focused = selected === word
    const open = focused && cursor === 'boundary'
    const highlighted = focused || (cursor === 'boundary' && selected === index + 1)
    const boundary =
      onBoundary && index > 0 ? (
        <button
          type="button"
          data-boundary={index}
          aria-expanded={open}
          contentEditable={false}
          aria-label={`Boundary ${index}`}
          className={cn(
            boundaryDot,
            'cursor-pointer hover:before:bg-foreground',
            open && 'before:bg-foreground',
          )}
          onClick={(event) => {
            event.stopPropagation()
            onBoundary(index)
          }}
          onDoubleClick={(event) => event.stopPropagation()}
        />
      ) : showBoundaries && index > 0 ? (
        <span aria-hidden className={boundaryDot} />
      ) : null
    return (
      <Fragment key={index}>
        {boundary}
        <span
          data-part={onBoundary ? index : undefined}
          data-mark-target={focused ? 'text' : undefined}
          data-lyric-start={startMs ?? undefined}
          data-lyric-end={line.words[index + 1]?.startMs ?? end}
          className={cn(
            'rounded-sm whitespace-pre-wrap',
            words && onBoundary && 'cursor-text hover:bg-foreground/5',
            words && onBoundary && index === 0 && '-ms-1 ps-1',
            words && onBoundary && index > 0 && !/^\s/.test(text) && 'ps-[0.25em]',
            words && onBoundary && index < line.words.length - 1 && !/\s$/.test(text) && 'pe-[0.25em]',
            words && onBoundary && index === line.words.length - 1 && '-me-1 pe-1',
            words && highlighted && 'bg-foreground/15 hover:bg-foreground/15',
            startMs !== null && 'bg-clip-text text-transparent',
          )}
          style={
            startMs === null
              ? undefined
              : {
                  // Clip the progress gradient to the glyphs and the highlight to the word box.
                  backgroundClip: 'text, border-box',
                  backgroundImage:
                    'linear-gradient(to right, var(--foreground) var(--sung, 0%), var(--unsung, var(--muted-foreground)) var(--sung, 0%)), none',
                }
          }
        >
          {text}
        </span>
      </Fragment>
    )
  })
}
