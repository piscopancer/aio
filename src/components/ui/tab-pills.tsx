import { motion } from 'motion/react'
import type { ComponentProps } from 'react'
import { TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'

export const tabPillClass =
  'relative isolate flex h-8 items-center gap-2 rounded-full px-3.5 text-sm font-semibold text-muted-foreground transition-colors hover:text-foreground [&_svg]:size-4'

export const tabPillTrackClass = 'bg-[color-mix(in_srgb,var(--surface),var(--foreground)_5%)]'
export const tabPillListClass = `flex shrink-0 items-center gap-0.5 rounded-full p-1 ${tabPillTrackClass}`

export function PillTabsTrigger({
  activeLayoutId,
  className,
  children,
  ...props
}: ComponentProps<typeof TabsTrigger> & { activeLayoutId: string | undefined }) {
  return (
    <TabsTrigger className={cn(tabPillClass, 'py-0 data-[state=active]:bg-transparent', className)} {...props}>
      {activeLayoutId !== undefined && <ActiveTabPill layoutId={activeLayoutId} />}
      {children}
    </TabsTrigger>
  )
}

export function CountPill({ count }: { count: number | undefined }) {
  if (count === undefined) return null
  return (
    <span className="rounded-full bg-current/10 px-1.5 text-xs font-medium tabular-nums opacity-70">
      {count.toLocaleString()}
    </span>
  )
}

/** The shared background that slides between tabs in the same list. */
export function ActiveTabPill({ layoutId, className }: { layoutId: string; className?: string }) {
  return (
    <motion.span
      aria-hidden="true"
      layoutId={layoutId}
      transition={{ type: 'spring', bounce: 0.15, duration: 0.25 }}
      className={cn('absolute inset-0 -z-10 rounded-full bg-foreground/15', className)}
    />
  )
}
