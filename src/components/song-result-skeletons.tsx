import { songDownloadButtonSize } from '@/components/song-download-button'
import { trackRowCoverClass, trackRowStyle } from '@/components/track-row-layout'
import { cn } from '@/lib/utils'

const resultRow = 'flex min-w-0 items-center gap-3 px-2'

export const songResultLayout = {
  compactRow: cn(resultRow, 'py-1.5'),
  dialogRow: cn(resultRow, 'py-2'),
  libraryRow: resultRow,
  compactCover: trackRowCoverClass,
  dialogCover: 'size-12 rounded-md',
  text: 'flex min-h-11 min-w-0 flex-1 flex-col justify-center',
  title: 'text-base',
  subtitle: 'text-sm',
  album: 'w-1/4 shrink-0 truncate text-sm',
  duration: 'shrink-0 pr-2 text-sm tabular-nums',
  durationColumn: 'w-20 text-right',
}

export function SongResultSkeletons({
  compact = false,
  matchLibraryRowSize = false,
  rows = 3,
  label = 'Searching YouTube Music…',
}: {
  compact?: boolean
  matchLibraryRowSize?: boolean
  rows?: number
  label?: string
}) {
  const rowClass = matchLibraryRowSize ? songResultLayout.libraryRow : songResultLayout.dialogRow
  const coverClass = compact || matchLibraryRowSize ? trackRowCoverClass : songResultLayout.dialogCover
  return (
    <>
      <p role="status" className="sr-only">
        {label}
      </p>
      <div aria-hidden="true" className="contents">
        {Array.from({ length: rows }, (_, row) => (
          <div
            key={row}
            className={compact ? songResultLayout.compactRow : rowClass}
            style={!compact && matchLibraryRowSize ? trackRowStyle : undefined}
          >
            <div className={cn('skeleton-pulse shrink-0', coverClass)} />
            <div className={songResultLayout.text}>
              <div className={cn('flex h-[1lh] items-center', songResultLayout.title)}>
                <div className="skeleton-pulse h-[1em] w-3/5 rounded-sm" />
              </div>
              <div className={cn('flex h-[1lh] items-center', songResultLayout.subtitle)}>
                <div className="skeleton-pulse h-[1em] w-2/5 rounded-sm" />
              </div>
            </div>
            {!compact && (
              <div className={songResultLayout.album}>
                <div className="skeleton-pulse h-[1em] w-3/4 rounded-sm" />
              </div>
            )}
            <div className={cn(songResultLayout.duration, !compact && songResultLayout.durationColumn)}>
              <div className={cn('skeleton-pulse h-[1em] w-[4ch] rounded-sm', !compact && 'ml-auto')} />
            </div>
            <div className={cn('skeleton-pulse shrink-0 rounded-full', songDownloadButtonSize)} />
          </div>
        ))}
      </div>
    </>
  )
}
