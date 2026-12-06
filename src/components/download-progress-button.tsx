import { DownloadIcon, LoaderCircleIcon, XIcon } from 'lucide-react'
import type { ComponentProps, MouseEvent } from 'react'
import { Hint } from '@/components/hint'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export const downloadButtonSize = 'h-8 w-14'
export const downloadProgressClass =
  'relative isolate overflow-hidden bg-[color-mix(in_srgb,var(--primary),var(--background)_40%)] text-black hover:text-black'

export function DownloadProgressFill({ percent }: { percent: number | undefined }) {
  if (percent === undefined) return null
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute inset-y-0 left-0 bg-primary transition-[width] motion-reduce:transition-none"
      style={{ width: `${percent}%` }}
    />
  )
}

type DownloadProgress = {
  title: string
  label: string
  percent: number | undefined
  onCancel?: () => void
  cancelLabel?: string
  canceling?: boolean
}

export function DownloadButton({
  className,
  children,
  progress,
  variant,
  asChild,
  ...props
}: ComponentProps<typeof Button> & { progress?: DownloadProgress | null }) {
  const onCancel = progress?.onCancel
  const readOnly = progress != null && onCancel === undefined
  const idleContent = children ?? <DownloadIcon className="text-white" />
  const classes = cn(
    'group/download px-0 tabular-nums',
    downloadButtonSize,
    progress != null
      ? downloadProgressClass
      : variant === undefined && 'bg-foreground/10 text-black hover:bg-foreground/15',
    readOnly && 'cursor-default',
    className,
  )
  const progressContent = progress != null && (
    <>
      <DownloadProgressFill percent={progress.percent} />
      <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <span
          className={cn(onCancel && 'group-focus-visible/download:hidden group-hover/download:hidden')}
        >
          {progress.percent === undefined ? (
            <LoaderCircleIcon className="motion-safe:animate-spin" />
          ) : (
            `${progress.percent}%`
          )}
        </span>
        {onCancel && <XIcon className="hidden group-focus-visible/download:block group-hover/download:block" />}
      </span>
    </>
  )
  const button = (
    <Button
      type={asChild ? undefined : 'button'}
      size="sm"
      {...props}
      asChild={asChild ?? false}
      variant={progress != null ? 'ghost' : variant}
      className={classes}
      {...(progress != null && {
        disabled: false,
        role: asChild ? 'progressbar' : undefined,
        'aria-label': onCancel ? (progress.cancelLabel ?? `Cancel downloading ${progress.title}`) : progress.title,
        'aria-valuenow': asChild ? progress.percent : undefined,
        'aria-disabled': !asChild && (readOnly || progress.canceling === true),
        'data-song-download': onCancel ? true : undefined,
        onClick: (event: MouseEvent<HTMLButtonElement>) => {
          if (asChild) return
          event.stopPropagation()
          if (!progress.canceling) onCancel?.()
        },
      })}
    >
      {progress == null ? idleContent : asChild ? (
        <span tabIndex={0}>{progressContent}</span>
      ) : (
        <>
          {children != null && <span className="invisible">{children}</span>}
          {progressContent}
        </>
      )}
    </Button>
  )
  return progress === undefined ? button : <Hint label={progress?.label}>{button}</Hint>
}

/** Shows the progress of a download that has already started. */
export function DownloadProgressButton({
  className,
  ...progress
}: DownloadProgress & { className?: string | undefined }) {
  return <DownloadButton className={className} asChild={progress.onCancel === undefined} progress={progress} />
}
