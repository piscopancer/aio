import { animate, useMotionValue, useMotionValueEvent, useReducedMotion } from 'motion/react'
import { type ComponentProps, type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Slider } from '@/components/ui/slider'
import { cn } from '@/lib/utils'

type SliderValue = NonNullable<ComponentProps<typeof Slider>['value']>[number]

/** Value shown while the user drags a slider, falling back to the backend value otherwise. */
export function useSliderDraft(value: SliderValue) {
  const [draft, setDraft] = useState<SliderValue | null>(null)
  return [draft ?? value, setDraft, draft !== null] as const
}

const sliderEase = [0.16, 1, 0.3, 1] as const
const clickTransition = { duration: 0.12, ease: sliderEase }
const progressTransition = { duration: 0.25, ease: 'linear' } as const
const seekProgressTimeoutMs = 500
const seekDragThresholdPx = 3
const progressProperty = '--player-slider-progress'
const sliderStyle: CSSProperties & { '--player-slider-ease': `cubic-bezier(${string})` } = {
  '--player-slider-ease': `cubic-bezier(${sliderEase.join(', ')})`,
}

/** Shared animated slider for seeking and volume. */
export function PlayerSlider({
  className,
  children,
  renderMarkers,
  value,
  max,
  onDraftChange,
  onApply,
  applyWhileDragging = false,
  animateWhileDragging = false,
  jumpThreshold,
  ...props
}: Pick<
  ComponentProps<typeof Slider>,
  | 'aria-label'
  | 'aria-describedby'
  | 'className'
  | 'children'
  | 'disabled'
  | 'step'
  | 'thumbContent'
  | 'thumbHint'
  | 'onPointerEnter'
  | 'onPointerLeave'
> & {
  value: SliderValue
  max: NonNullable<ComponentProps<typeof Slider>['max']>
  onDraftChange: (value: SliderValue | null) => void
  onApply: (value: SliderValue) => void
  renderMarkers?: (seek: (value: SliderValue) => void) => ReactNode
  applyWhileDragging?: boolean
  animateWhileDragging?: boolean
  jumpThreshold?: SliderValue
}) {
  const [pressed, setPressed] = useState(false)
  const [dragging, setDragging] = useState(false)
  const pointer = useRef<{
    id: PointerEvent['pointerId']
    startX: PointerEvent['clientX']
    dragging: boolean
    target?: SliderValue
    grip?: { width: number; travel: number; offset: number }
  } | null>(null)
  const reducedMotion = useReducedMotion()
  const progress = Math.min(1, Math.max(0, value / max))
  const animatedProgress = useMotionValue(progress)
  const sliderRef = useRef<HTMLDivElement>(null)
  const stopProgressAnimation = useRef<VoidFunction | null>(null)
  const previous = useRef({ value, max })
  const seekAnimation = useRef<{
    origin: SliderValue
    target: SliderValue
    deadline: ReturnType<typeof performance.now>
    finished: boolean
  } | null>(null)
  const directSeekDrag = !applyWhileDragging && !animateWhileDragging
  const animateInteraction = pressed && (!dragging || animateWhileDragging)
  const skipAnimation = reducedMotion || (dragging && !animateWhileDragging)

  useMotionValueEvent(animatedProgress, 'change', (current) => {
    sliderRef.current?.style.setProperty(progressProperty, String(current))
  })

  useLayoutEffect(() => {
    sliderRef.current?.style.setProperty(progressProperty, String(animatedProgress.get()))
  }, [animatedProgress])

  const animateProgress = useCallback(
    (target: SliderValue, transition: typeof clickTransition | typeof progressTransition, onComplete?: VoidFunction) => {
      stopProgressAnimation.current?.()
      let active = true
      const animation = animate(animatedProgress.get(), target, {
        ...transition,
        onUpdate: (current) => {
          if (active) animatedProgress.set(current)
        },
        onComplete: () => {
          if (!active) return
          active = false
          stopProgressAnimation.current = null
          onComplete?.()
        },
      })
      stopProgressAnimation.current = () => {
        // Motion can sample the old animation one last time inside stop().
        active = false
        animation.stop()
      }
    },
    [animatedProgress],
  )

  const jumpProgress = useCallback((next: SliderValue) => {
    seekAnimation.current = null
    stopProgressAnimation.current?.()
    stopProgressAnimation.current = null
    animatedProgress.jump(next)
  }, [animatedProgress])

  useEffect(() => {
    const last = previous.current
    const changed = value !== last.value || max !== last.max
    previous.current = { value, max }
    if (directSeekDrag && pointer.current?.dragging) return
    if (skipAnimation) {
      jumpProgress(progress)
      return
    }
    if (!changed) return

    const seek = seekAnimation.current
    if (seek !== null && max === last.max) {
      if (!seek.finished) return
      const stale = Math.abs(value - seek.origin) < Math.abs(value - seek.target)
      if (stale && performance.now() < seek.deadline) return
    }
    seekAnimation.current = null

    const delta = value - last.value
    const jumped = seek === null && jumpThreshold !== undefined && max === last.max && (delta < 0 || delta >= jumpThreshold)
    const transition = animateInteraction
      ? clickTransition
      : jumped
        ? { ...progressTransition, ease: sliderEase }
        : progressTransition
    animateProgress(progress, transition)
  }, [animateInteraction, animateProgress, directSeekDrag, jumpProgress, jumpThreshold, max, progress, skipAnimation, value])

  useEffect(() => () => {
    seekAnimation.current = null
    stopProgressAnimation.current?.()
    stopProgressAnimation.current = null
  }, [])

  function endGesture(pointerId: PointerEvent['pointerId']) {
    const gesture = pointer.current
    if (gesture?.id !== pointerId) return
    if (gesture.target !== undefined && !applyWhileDragging) seekAnimation.current = null
    pointer.current = null
    onDraftChange(null)
    setPressed(false)
    setDragging(false)
  }

  function animateSeek(next: SliderValue) {
    if (reducedMotion) return
    const seek = { origin: value, target: next, deadline: performance.now() + seekProgressTimeoutMs, finished: false }
    seekAnimation.current = seek
    animateProgress(Math.min(1, Math.max(0, next / max)), clickTransition, () => {
      seek.finished = true
    })
  }

  function seekToMarker(next: SliderValue) {
    if (pointer.current === null) animateSeek(next)
    onApply(next)
  }

  function showDragPosition(next: SliderValue) {
    jumpProgress(Math.min(1, Math.max(0, next / max)))
  }

  return (
    <div
      ref={sliderRef}
      data-slot="player-slider"
      data-pressed={pressed || undefined}
      className={cn('group/player relative flex min-w-0', className)}
      style={sliderStyle}
    >
      <Slider
        {...props}
        max={max}
        value={[value]}
        onPointerDown={(event) => {
          if (props.disabled || event.button !== 0 || !event.isPrimary) return
          seekAnimation.current = null
          pointer.current = { id: event.pointerId, startX: event.clientX, dragging: false }
          if (props.thumbContent != null) {
            // Radix maps the full track to the value range. A wide thumb travels only
            // the remaining width, and a grab near its edge should keep that offset.
            const thumb = event.currentTarget.querySelector<HTMLElement>('[data-slot="slider-content-thumb"]')
            if (thumb) {
              const { width, left, right } = event.currentTarget.getBoundingClientRect()
              const travel = width - thumb.getBoundingClientRect().width
              const x = event.currentTarget.dir === 'rtl' ? right - event.clientX : event.clientX - left
              const offset = event.target === thumb ? x - progress * travel : (width - travel) / 2
              if (travel > 0) pointer.current.grip = { width, travel, offset }
            }
          }
          onDraftChange(value)
          setPressed(true)
        }}
        onPointerMove={(event) => {
          const gesture = pointer.current
          if (gesture?.id !== event.pointerId || gesture.dragging || (event.buttons & 1) === 0) return
          if (applyWhileDragging || Math.abs(event.clientX - gesture.startX) >= seekDragThresholdPx) {
            gesture.dragging = true
            if (directSeekDrag) showDragPosition(gesture.target ?? value)
            setDragging(true)
          }
        }}
        onPointerUp={(event) => {
          const gesture = pointer.current
          if (gesture?.id !== event.pointerId) return
          if (!applyWhileDragging && gesture.target !== undefined) {
            const target = gesture.target
            delete gesture.target
            onApply(target)
          }
          // Radix may still commit this gesture in its pointer-up handler.
          queueMicrotask(() => {
            if (pointer.current === gesture) endGesture(gesture.id)
          })
        }}
        onPointerCancel={(event) => endGesture(event.pointerId)}
        onLostPointerCapture={(event) => endGesture(event.pointerId)}
        onValueChange={([raw]) => {
          const gesture = pointer.current
          if (raw === undefined || gesture === null) return
          const grip = gesture.grip
          const next = grip
            ? Math.max(0, Math.min(max, (raw * grip.width - grip.offset * max) / grip.travel))
            : raw
          if (!applyWhileDragging && !gesture.dragging) {
            if (gesture.target !== undefined) return
            animateSeek(next)
          }
          gesture.target = next
          if (directSeekDrag && gesture.dragging) showDragPosition(next)
          onDraftChange(next)
          if (applyWhileDragging) onApply(next)
        }}
        onValueCommit={([next]) => {
          if (next !== undefined && pointer.current === null) onApply(next)
        }}
      >
        {renderMarkers?.(seekToMarker)}
      </Slider>
      {children}
    </div>
  )
}
