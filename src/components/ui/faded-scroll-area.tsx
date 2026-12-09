import { type ComponentProps, useLayoutEffect, useRef } from 'react'
import { ScrollArea } from '@/components/ui/scroll-area'
import { createScrollFade } from '@/lib/scroll-fade'

const observeVerticalFade = createScrollFade('vertical', 20, 32)

/** Vertical scroll area that fades the edges with more content beyond them. */
export function FadedScrollArea(props: Omit<ComponentProps<typeof ScrollArea>, 'viewportRef'>) {
  const viewportRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    // Radix wraps all children in one element, so observing it covers changes anywhere in the content.
    const content = viewport?.firstElementChild
    if (viewport === null || !(content instanceof HTMLElement)) return undefined
    return observeVerticalFade(viewport, content)
  }, [])

  return <ScrollArea {...props} viewportRef={viewportRef} />
}
