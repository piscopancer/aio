import { motion } from 'motion/react'

export const tabPillClass =
  'relative isolate flex h-8 items-center gap-2 rounded-full px-3.5 text-sm font-semibold text-muted-foreground transition-colors hover:text-foreground [&_svg]:size-4'

export const tabPillListClass =
  'flex shrink-0 items-center gap-0.5 rounded-full bg-[color-mix(in_srgb,var(--surface),var(--foreground)_5%)] p-1'

/** The shared background that slides between tabs in the same list. */
export function ActiveTabPill({ layoutId }: { layoutId: string }) {
  return (
    <motion.span
      aria-hidden="true"
      layoutId={layoutId}
      transition={{ type: 'spring', bounce: 0.15, duration: 0.25 }}
      className="absolute inset-0 -z-10 rounded-full bg-foreground/15"
    />
  )
}
