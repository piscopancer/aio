import { LoaderCircleIcon, XIcon } from 'lucide-react'
import { Hint } from '@/components/hint'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export const downloadButtonSize = 'h-8 w-14'

/** Shows the progress of a download that has already started. */
export function DownloadProgressButton({
  title,
  label,
  percent,
  onCancel,
  canceling = false,
  className,
}: {
  title: string
  label: string
  percent: number | undefined
  onCancel?: () => void
  canceling?: boolean
  className?: string | undefined
}) {
  const classes = cn(
    'group/download relative isolate overflow-hidden bg-[color-mix(in_srgb,var(--primary),var(--background)_40%)] px-0 text-black tabular-nums hover:text-black',
    downloadButtonSize,
    className,
  )
  const fill = percent === undefined ? null : (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute inset-y-0 left-0 bg-primary transition-[width] motion-reduce:transition-none"
      style={{ width: `${percent}%` }}
    />
  )
  const value =
    percent === undefined ? (
      <LoaderCircleIcon className="motion-safe:animate-spin" />
    ) : (
      <span>{percent}%</span>
    )

  return (
    <Hint label={label}>
      {onCancel === undefined ? (
        <Button asChild variant="ghost" size="sm" className={cn(classes, 'cursor-default')}>
          <span role="progressbar" aria-label={title} aria-valuenow={percent} tabIndex={0}>
            {fill}
            <span className="relative">{value}</span>
          </span>
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-song-download
          aria-label={`Cancel downloading ${title}`}
          aria-disabled={canceling}
          className={classes}
          onClick={(event) => {
            event.stopPropagation()
            if (!canceling) onCancel()
          }}
        >
          {fill}
          <span className="relative group-focus-visible/download:hidden group-hover/download:hidden">{value}</span>
          <XIcon className="relative hidden group-focus-visible/download:block group-hover/download:block" />
        </Button>
      )}
    </Hint>
  )
}
