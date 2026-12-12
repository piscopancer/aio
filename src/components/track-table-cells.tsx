import { formatDistance, formatDistanceStrict, fromUnixTime } from 'date-fns'
import { millisecondsInMinute } from 'date-fns/constants'
import { ChevronDownIcon, ChevronUpIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Track } from '@/bindings'
import { Hint } from '@/components/hint'
import type { TrackSort, TrackSortKey } from '@/lib/track-sort'
import { cn } from '@/lib/utils'

const addedDateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'medium' })

export function AddedTime({ timestamp, now }: { timestamp: NonNullable<Track['fileCreatedAt']>; now: number }) {
  const date = fromUnixTime(timestamp)
  const relative =
    Math.abs(now - date.getTime()) < millisecondsInMinute
      ? formatDistance(date, now, { addSuffix: true })
      : formatDistanceStrict(date, now, { addSuffix: true, roundingMethod: 'floor' })

  return (
    <div className="flex min-w-0 justify-end pr-4">
      <Hint label={addedDateFormatter.format(date)}>
        <time dateTime={date.toISOString()} className="truncate text-right text-sm text-muted-foreground tabular-nums">
          {relative}
        </time>
      </Hint>
    </div>
  )
}

export function TrackSortHeader({
  column,
  sort,
  onSort,
  label,
  align = 'start',
  className,
  children,
}: {
  column: TrackSortKey
  sort: TrackSort | undefined
  onSort: (key: TrackSortKey) => void
  label: string
  align?: 'start' | 'end'
  className?: string
  children: ReactNode
}) {
  const direction = sort?.key === column ? sort.direction : undefined
  const Chevron = direction === 'desc' ? ChevronDownIcon : ChevronUpIcon
  return (
    <button
      type="button"
      aria-label={`Sort by ${label.toLowerCase()}`}
      onClick={() => onSort(column)}
      className={cn(
        '-mx-2 flex cursor-pointer items-center gap-1.5 self-stretch px-2 hover:text-foreground',
        direction !== undefined && 'text-foreground',
        align === 'end' && 'flex-row-reverse',
        className,
      )}
    >
      {children}
      {direction !== undefined && <Chevron className="size-4 text-primary" />}
    </button>
  )
}
