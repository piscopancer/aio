import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

const badgePlacements = {
  'top-left': 'top-[var(--cover-control-inset,var(--spacing))] left-[var(--cover-control-inset,var(--spacing))]',
  'bottom-left': 'bottom-[var(--cover-control-inset,var(--spacing))] left-[var(--cover-control-inset,var(--spacing))]',
  'bottom-right': 'right-1 bottom-1',
} as const

const badgeLayouts = {
  icon: 'size-6',
  content: 'h-6 gap-1 px-2',
} as const

/** A badge over a positioned parent, with room for an icon or a group of values. */
export function OverlayBadge({
  placement,
  layout = 'content',
  className,
  ...props
}: ComponentProps<'span'> & {
  placement?: keyof typeof badgePlacements
  layout?: keyof typeof badgeLayouts
}) {
  return (
    <span
      className={cn(
        'pointer-events-none absolute flex items-center justify-center rounded-full bg-surface/70 text-sm text-foreground tabular-nums shadow-md',
        badgeLayouts[layout],
        placement && badgePlacements[placement],
        className,
      )}
      {...props}
    />
  )
}
