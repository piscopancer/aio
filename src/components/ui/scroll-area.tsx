import { motion } from 'motion/react'
import { ScrollArea as ScrollAreaPrimitive } from 'radix-ui'
import type { ComponentProps, Ref } from 'react'
import { cn } from '@/lib/utils'

const MotionViewport = motion.create(ScrollAreaPrimitive.Viewport)

/** Vertical bars appear on scroll, horizontal bars on hover. `viewportRef` gets the element that actually scrolls. */
function ScrollArea({
  className,
  children,
  viewportRef,
  viewportClassName,
  orientation = 'vertical',
  hideScrollbar = false,
  ...props
}: Omit<ComponentProps<typeof ScrollAreaPrimitive.Root>, 'type'> & {
  viewportRef?: Ref<HTMLDivElement> | undefined
  viewportClassName?: string | undefined
  orientation?: ComponentProps<typeof ScrollAreaPrimitive.Scrollbar>['orientation']
  /** Leaves the bar out even while the area scrolls, for scrolling the app does by itself, which then does not render the bar on every frame. */
  hideScrollbar?: boolean | undefined
}) {
  const horizontal = orientation === 'horizontal'
  const Viewport = horizontal ? MotionViewport : ScrollAreaPrimitive.Viewport
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      type={horizontal ? 'hover' : 'scroll'}
      className={cn('relative isolate overflow-hidden', className)}
      {...props}
    >
      {/* the content wrapper is a table by default, which lets wide content stretch the area instead of being held to its width */}
      <Viewport
        ref={viewportRef}
        {...(horizontal && { layoutScroll: true })}
        className={cn('size-full rounded-[inherit]', !horizontal && '[&>div]:block!', viewportClassName)}
      >
        {children}
      </Viewport>
      {!hideScrollbar && (
        <ScrollAreaPrimitive.Scrollbar
          data-slot="scroll-area-scrollbar"
          orientation={orientation}
          // kept mounted while hidden, so it can fade out rather than vanish
          forceMount
          className={cn(
            'z-20 flex touch-none p-0.5 transition-opacity duration-300 select-none data-[state=hidden]:pointer-events-none data-[state=hidden]:opacity-0',
            horizontal ? 'h-2 flex-col' : 'w-2',
          )}
        >
          <ScrollAreaPrimitive.Thumb className="relative flex-1 rounded-full bg-foreground/25 transition-colors hover:bg-foreground/40 active:bg-foreground/50" />
        </ScrollAreaPrimitive.Scrollbar>
      )}
    </ScrollAreaPrimitive.Root>
  )
}

export { ScrollArea }
