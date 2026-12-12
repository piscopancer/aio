import type { ComponentProps, ReactNode } from 'react'
import { Shortcut } from '@/components/ui/shortcut'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/** Tooltip around a single control, with the keys that do the same when given. */
export function Hint({
  label,
  side,
  align,
  keys,
  contentClassName,
  children,
}: {
  label?: ReactNode
  side?: ComponentProps<typeof TooltipContent>['side']
  align?: ComponentProps<typeof TooltipContent>['align']
  keys?: readonly string[]
  contentClassName?: ComponentProps<typeof TooltipContent>['className']
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      {(label !== undefined || keys !== undefined) && (
        <TooltipContent
          {...(side && { side })}
          {...(align && { align })}
          className={cn(keys && 'flex items-center gap-2', contentClassName)}
        >
          {label}
          {keys && <Shortcut keys={keys} />}
        </TooltipContent>
      )}
    </Tooltip>
  )
}
