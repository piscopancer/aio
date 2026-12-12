import { Popover as PopoverPrimitive } from 'radix-ui'
import type { ComponentProps, RefObject } from 'react'
import { cn } from '@/lib/utils'

function Popover(props: ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />
}

function PopoverTrigger(props: ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverAnchor(props: ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />
}

function PopoverClose(props: ComponentProps<typeof PopoverPrimitive.Close>) {
  return <PopoverPrimitive.Close data-slot="popover-close" {...props} />
}

function PopoverContent({
  className,
  align = 'end',
  sideOffset = 8,
  ...props
}: ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'z-50 rounded-lg bg-popover p-2 text-popover-foreground shadow-2xl outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
}

export function fieldPopoverProps(anchorRef: RefObject<HTMLElement | null>, className: string) {
  return {
    align: 'start',
    className: cn('w-(--radix-popover-trigger-width)', className),
    onOpenAutoFocus: (event) => event.preventDefault(),
    onInteractOutside: (event) => {
      if (event.target instanceof Node && anchorRef.current?.contains(event.target)) event.preventDefault()
    },
  } satisfies ComponentProps<typeof PopoverContent>
}

export { Popover, PopoverAnchor, PopoverClose, PopoverContent, PopoverTrigger }
