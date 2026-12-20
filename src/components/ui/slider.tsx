import { GripHorizontalIcon } from 'lucide-react'
import { Slider as SliderPrimitive } from 'radix-ui'
import type { ComponentProps, ReactNode } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/** Thin player slider: the range turns accent and the thumb appears on hover; `thumbHint`, when given, floats over the thumb and follows it. */
function Slider({
  children,
  className,
  thumbContent,
  thumbHint = null,
  ...props
}: ComponentProps<typeof SliderPrimitive.Root> & { thumbContent?: ReactNode; thumbHint?: string | null }) {
  const thumbLabel = {
    'aria-label': props['aria-label'],
    'aria-describedby': props['aria-describedby'],
  }
  const thumb = thumbContent != null ? (
    <SliderPrimitive.Thumb
      {...thumbLabel}
      data-slot="slider-content-thumb"
      className="relative flex w-max cursor-grab items-center justify-center rounded-full bg-white px-2 py-0.5 text-background shadow-md hover:bg-neutral-300 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 group-data-pressed/player:cursor-grabbing"
    >
      <span className="pointer-events-none whitespace-nowrap group-data-pressed/player:invisible">{thumbContent}</span>
      <GripHorizontalIcon className="pointer-events-none absolute hidden size-4 group-data-pressed/player:block" />
    </SliderPrimitive.Thumb>
  ) : (
    <span
      aria-hidden
      data-slot="slider-thumb"
      className="pointer-events-none absolute top-1/2 size-(--slider-thumb-size) -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground opacity-0 shadow-md group-hover:opacity-100 rtl:translate-x-1/2"
    />
  )
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      className={cn(
        'group relative flex w-full touch-none items-center select-none [--slider-thumb-size:calc(var(--spacing)*3)] data-[disabled]:opacity-50',
        thumbContent == null
          ? 'h-4'
          : 'h-full motion-safe:[&>span]:transition-[left,right] motion-safe:[&>span]:duration-120 motion-safe:[&>span]:ease-(--player-slider-ease)',
        className,
      )}
      {...props}
    >
      <div
        data-slot="slider-track"
        className="relative h-1 grow overflow-hidden rounded-full bg-foreground/30"
      >
        <div
          data-slot="slider-range"
          className="absolute h-full rounded-full bg-foreground group-hover:bg-primary"
        />
      </div>
      {thumbContent == null && <SliderPrimitive.Thumb {...thumbLabel} className="block size-(--slider-thumb-size) opacity-0" />}
      <Tooltip open={thumbHint !== null}>
        <TooltipTrigger asChild>{thumb}</TooltipTrigger>
        {/* repositioned every frame, since the thumb moves without anything resizing */}
        <TooltipContent updatePositionStrategy="always" className="tabular-nums">
          {thumbHint}
        </TooltipContent>
      </Tooltip>
      {children}
    </SliderPrimitive.Root>
  )
}

export { Slider }
