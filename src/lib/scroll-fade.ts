const smoothstep = (t: number) => t * t * (3 - 2 * t)

const FADE_STEPS = 12

const fadeStops = (length: string, toward: 'start' | 'end') =>
  Array.from({ length: FADE_STEPS + 1 }, (_, step) => {
    const t = step / FADE_STEPS
    const offset = toward === 'start' ? `calc(${length} * ${t})` : `calc(100% - ${length} * ${1 - t})`
    const opacity = smoothstep(toward === 'start' ? t : 1 - t)
    return `rgb(0 0 0 / ${opacity.toFixed(3)}) ${offset}`
  }).join(', ')

/** Fade each edge in proportion to the amount of content still hidden beyond it. */
export function createScrollFade(axis: 'horizontal' | 'vertical', maxLength: number, rampDistance: number) {
  const horizontal = axis === 'horizontal'
  const direction = horizontal ? 'right' : 'bottom'
  const maskImage = `linear-gradient(to ${direction}, ${fadeStops('var(--fade-before)', 'start')}, ${fadeStops('var(--fade-after)', 'end')})`
  const fadeLength = (distance: number) => maxLength * smoothstep(Math.min(distance / rampDistance, 1))

  return (viewport: HTMLElement, content: HTMLElement, onMeasure?: (before: number, after: number) => void) => {
    viewport.style.maskImage = maskImage
    const measure = () => {
      const position = horizontal ? viewport.scrollLeft : viewport.scrollTop
      const extent = horizontal
        ? viewport.scrollWidth - viewport.clientWidth
        : viewport.scrollHeight - viewport.clientHeight
      const before = Math.max(0, position)
      const after = Math.max(0, extent - position)
      viewport.style.setProperty('--fade-before', `${fadeLength(before)}px`)
      viewport.style.setProperty('--fade-after', `${fadeLength(after)}px`)
      onMeasure?.(before, after)
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    observer.observe(content)
    viewport.addEventListener('scroll', measure, { passive: true })
    return () => {
      observer.disconnect()
      viewport.removeEventListener('scroll', measure)
    }
  }
}
