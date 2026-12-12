import type { ReactNode } from 'react'
import type { TrackChapter } from '@/bindings'
import { formatClock } from '@/lib/format'
import { cn } from '@/lib/utils'

export const chapterPopoverProps = {
  side: 'top',
  'aria-label': 'Chapters',
  className: 'w-72 max-w-(--radix-popover-content-available-width)',
} as const

export function ChapterHint({ title, startMs }: TrackChapter) {
  return (
    <>
      {title && <span className="block">{title}</span>}
      <span className="block text-muted-foreground tabular-nums">{formatClock(startMs)}</span>
    </>
  )
}

export function ChapterList({
  chapters,
  rowClassName,
  renderChapter,
}: {
  chapters: readonly TrackChapter[]
  rowClassName?: string
  renderChapter: (chapter: TrackChapter, index: number, time: ReactNode) => ReactNode
}) {
  return (
    <ol className="grid grid-cols-[auto_minmax(0,1fr)] gap-y-0.5">
      {chapters.map((chapter, index) => (
        <li key={`${chapter.startMs}-${index}`} className={cn('col-span-full grid grid-cols-subgrid', rowClassName)}>
          {renderChapter(chapter, index, <span className="tabular-nums">{formatClock(chapter.startMs)}</span>)}
        </li>
      ))}
    </ol>
  )
}
