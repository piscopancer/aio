import { songDownloadButtonSize } from '@/components/song-download-button'
import { cn } from '@/lib/utils'

export const songResultLayout = {
  compactRow: 'flex min-w-0 items-center gap-3 px-2 py-1.5',
  dialogRow: 'flex min-w-0 items-center gap-3 p-2',
  compactCover: 'size-10 rounded-sm',
  dialogCover: 'size-12 rounded-md',
  text: 'flex min-h-11 min-w-0 flex-1 flex-col justify-center',
  title: 'text-base',
  subtitle: 'text-sm',
  duration: 'shrink-0 pr-2 text-sm tabular-nums',
}

export function SongResultSkeletons({ compact = false }: { compact?: boolean }) {
  return (
    <>
      <p role="status" className="sr-only">
        Searching YouTube Music…
      </p>
      <div aria-hidden="true" className="contents">
        {[0, 1, 2].map((row) => (
          <div key={row} className={compact ? songResultLayout.compactRow : songResultLayout.dialogRow}>
            <div
              className={cn('skeleton-pulse shrink-0', compact ? songResultLayout.compactCover : songResultLayout.dialogCover)}
            />
            <div className={songResultLayout.text}>
              <div className={cn('flex h-[1lh] items-center', songResultLayout.title)}>
                <div className="skeleton-pulse h-[1em] w-3/5 rounded-sm" />
              </div>
              <div className={cn('flex h-[1lh] items-center', songResultLayout.subtitle)}>
                <div className="skeleton-pulse h-[1em] w-2/5 rounded-sm" />
              </div>
            </div>
            {!compact && (
              <div className={songResultLayout.duration}>
                <div className="skeleton-pulse h-[1em] w-[4ch] rounded-sm" />
              </div>
            )}
            <div className={cn('skeleton-pulse shrink-0 rounded-full', songDownloadButtonSize)} />
          </div>
        ))}
      </div>
    </>
  )
}
