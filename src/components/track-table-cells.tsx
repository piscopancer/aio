import { formatDistance, formatDistanceStrict, fromUnixTime } from 'date-fns'
import { millisecondsInMinute } from 'date-fns/constants'
import { ChevronDownIcon, ChevronUpIcon, ClockIcon } from 'lucide-react'
import type { ComponentProps } from 'react'
import type { FoundSong, Track } from '@/bindings'
import { Hint } from '@/components/hint'
import { formatClock } from '@/lib/format'
import { TRACK_SORT_KEYS, type TrackSort, type TrackSortKey } from '@/lib/track-sort'
import { cn } from '@/lib/utils'

const addedDateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'medium' })

const sortFields = {
  title: { label: 'Title', align: 'start' },
  album: { label: 'Album', align: 'start' },
  duration: { label: 'Duration', align: 'end' },
  fileCreatedAt: { label: 'Added', align: 'end' },
} as const satisfies Record<TrackSortKey, { label: string; align: 'start' | 'end' }>

export const trackSortColumns = TRACK_SORT_KEYS.map((column) => ({ column, align: sortFields[column].align }))

export function TrackDuration({
  durationMs,
  role,
  className = 'pr-4 text-right text-sm text-muted-foreground tabular-nums',
}: Pick<FoundSong, 'durationMs'> & Pick<ComponentProps<'span'>, 'role' | 'className'>) {
  return (
    <span role={role} className={className}>
      {durationMs === null ? null : formatClock(durationMs)}
    </span>
  )
}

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
  className,
}: {
  column: TrackSortKey
  sort: TrackSort | undefined
  onSort: (key: TrackSortKey) => void
  className?: string | undefined
}) {
  const { label, align } = sortFields[column]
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
      {column === 'duration' ? <ClockIcon className="size-4" /> : label}
      {direction !== undefined && <Chevron className="size-4 text-primary" />}
    </button>
  )
}
