import { type MotionValue, animate, easeInOut, interpolate, mix, useMotionValue, usePresence } from 'motion/react'
import { type RefObject, useLayoutEffect, useMemo, useRef } from 'react'
import blossom from '@/assets/apricot-blossom-cutout-core-puffy.svg'
import type { LyricLine } from '@/bindings'
import { lyricProgress } from '@/lib/lrc'

const petalCount = 5
const bloomStagger = 0.25
const fullScale = 1.6
const backgroundDimming = 0.3
const peakTextOpacity = 0.75
const shiftByDuration = interpolate([1000, 5000], [0.6, 1], { ease: easeInOut })
const minimumScale = fullScale * 0.4
const rampFraction = 0.5
const growthAnchor = 0.2 / rampFraction
const anchorLevel = (fullScale * 0.9 - minimumScale) / (fullScale - minimumScale)
// Both curves run to the peak. Their blend reaches 90% size without switching curves at the anchor.
const rise = (t: number) => 1 - (1 - t) ** 9 * (1 + 9 * t)
const stretch = (t: number) => (8 * t - t ** 8) / 7
const stretchWeight = (rise(growthAnchor) - anchorLevel) / (rise(growthAnchor) - stretch(growthAnchor))
const growthCurve = (t: number) => mix(rise(t), stretch(t), stretchWeight)

const step = 360 / petalCount
const petals = Array.from({ length: petalCount }, (_, index) => index)
const degreesPerMs = 360 / 40_000
const seekExitMs = 300
const petalFadePart = 0.6
const petalScale = interpolate([0, 0.7, 1], [0.8, 1.1, 1], { ease: easeInOut })
const entranceMs = 900
const petalDelayMs = 60
const firstPetalMs = entranceMs - (petalCount - 1) * petalDelayMs
const edgeStagger = petalDelayMs / firstPetalMs
const backgroundScale = 6
const backgroundResolution = 1 / 4
const backgroundBlur = 0.036
const petalBlur = (opacity: number) => (1 - opacity) * 0.075
const openingBlur = (visibility: number) => (1 - visibility) * 0.2
const glowRadius = (level: number) => level * 0.3
const glowPercent = (level: number) => level * 70
// Split the 64-unit SVG in the transparent gap between the core (r=11) and petals (r=13).
const coreRatio = 11 / 64
const gapRatio = 12 / 64

function petalPhase(value: number, index: number, stagger: number) {
  const start = index * stagger
  const span = 1 + (petalCount - 1) * stagger
  return lyricProgress(value * span, start, start + 1)
}

function blossomFrame(elapsed: number, duration: number) {
  const position = lyricProgress(elapsed, 0, duration)
  const ramp = Math.min(1, Math.min(position, 1 - position) / rampFraction)
  const entrance = Math.min(1 / 3, entranceMs / (duration * rampFraction))
  const bloom = entrance * (firstPetalMs / entranceMs)
  const opening = Math.min(1, ramp / entrance)
  const progress = Math.max(0, (ramp - bloom) / (1 - bloom))
  return {
    level: growthCurve(ramp),
    visibility: easeInOut(opening),
    rotate: elapsed * degreesPerMs,
    petals: petals.map((index) => {
      // Mirror time and order together so the first petal to brighten also fades first.
      const order = position <= 0.5 ? index : petalCount - 1 - index
      const visible = easeInOut(petalPhase(opening, order, edgeStagger))
      const phase = petalPhase(progress, order, bloomStagger)
      return { scale: visible * petalScale(phase), opacity: visible * mix(0.4, 1, easeInOut(phase)) }
    }),
  }
}

type BlossomFrame = ReturnType<typeof blossomFrame>

type BlossomShifts = Map<number, { shift: number; level: number }>
type NearbyRow = { index: number; text: HTMLElement | null }

function resetRow(row: HTMLElement, text: HTMLElement | null) {
  if (text) text.style.opacity = ''
  if (!row.style.translate) return
  row.style.translate = ''
  row.style.willChange = ''
}

function updateRow(row: HTMLElement, { index, text }: NearbyRow, shifts: BlossomShifts, opacity: string) {
  if (!shifts.size) return resetRow(row, text)
  if (text) text.style.opacity = opacity
  let y = 0
  shifts.forEach((offset, source) => {
    y += Math.sign(index - source) * offset.shift
  })
  if (!y) return resetRow(row, null)
  if (!row.style.translate) row.style.willChange = 'transform'
  row.style.translate = `0 ${y}px`
}

/** Shift both sides without moving the layout centers used for automatic scrolling. */
export function useActiveBlossom(
  listRef: RefObject<HTMLDivElement | null>,
  scrollRef: RefObject<HTMLDivElement | null>,
  lines: LyricLine[],
  active: number,
  duration: number,
  hasCredit: boolean,
) {
  const shifts = useRef<BlossomShifts>(new Map())
  const nearby = useRef(new Map<HTMLElement, NearbyRow>())
  const textOpacity = useRef('')
  const background = useRef<HTMLCanvasElement | null | undefined>(undefined)
  useLayoutEffect(() => {
    const list = listRef.current
    const root = scrollRef.current
    if (!list || !root) return
    const rows = nearby.current
    // Include a buffer so incoming lines already have their offset during a scroll or seek.
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!(target instanceof HTMLElement)) continue
          if (isIntersecting) {
            const index = Number(target.dataset['index'] ?? lines.length)
            // A flower shares its row with the backing voice, so only dim that voice there.
            const text = lines[index]?.text ? target : target.querySelector<HTMLElement>('[data-blossom-backing]')
            const entry = { index, text }
            rows.set(target, entry)
            if (shifts.current.size) updateRow(target, entry, shifts.current, textOpacity.current)
          } else {
            const entry = rows.get(target)
            if (entry) resetRow(target, entry.text)
            rows.delete(target)
          }
        }
      },
      { root, rootMargin: '300px 0px' },
    )
    for (const row of list.children) observer.observe(row)
    return () => {
      observer.disconnect()
      rows.forEach(({ text }, row) => resetRow(row, text))
      rows.clear()
    }
  }, [listRef, scrollRef, lines, hasCredit])
  useLayoutEffect(
    () => () => {
      background.current?.style.removeProperty('filter')
      background.current = undefined
    },
    [],
  )
  return useMemo(() => {
    const line = lines[active]
    if (!line || line.text) return
    const end = lines[active + 1]?.startMs ?? duration
    const shiftScale = shiftByDuration(end - line.startMs)
    const setShift = (height: number, level: number) => {
      const shift = height * level * shiftScale
      const list = listRef.current
      const offsets = shifts.current
      const previous = offsets.get(active)
      if (!list || (!previous && !level) || (previous?.shift === shift && previous.level === level)) return
      if (level) offsets.set(active, { shift, level })
      else offsets.delete(active)
      if (background.current === undefined) {
        background.current =
          list.closest('[data-lyrics-view]')?.querySelector<HTMLCanvasElement>(':scope > canvas') ?? null
      }
      let intensity = 0
      offsets.forEach((value) => {
        intensity = Math.max(intensity, value.level)
      })
      textOpacity.current = String(mix(1, peakTextOpacity, intensity))
      const canvas = background.current
      if (canvas) canvas.style.filter = intensity ? `brightness(${1 - backgroundDimming * intensity})` : ''
      const row = list.children.item(active)
      // Only a second voice inside the flower's own row needs a separate offset.
      if (row instanceof HTMLElement && row.childElementCount > 1) {
        if (shift) row.style.setProperty('--blossom-shift', `${shift}px`)
        else row.style.removeProperty('--blossom-shift')
      }
      nearby.current.forEach((entry, target) => updateRow(target, entry, offsets, textOpacity.current))
    }
    return { start: line.startMs, end, setShift }
  }, [listRef, lines, active, duration])
}

export type BlossomTiming = NonNullable<ReturnType<typeof useActiveBlossom>>

export function LyricBlossom({ playback: clock, timing }: { playback: MotionValue<number>; timing: BlossomTiming }) {
  const { start, end, setShift } = timing
  const flower = useRef<HTMLSpanElement>(null)
  const foreground = useRef<HTMLCanvasElement>(null)
  const background = useRef<HTMLCanvasElement>(null)
  const [present, remove] = usePresence()
  const exiting = useRef(false)
  const duration = Math.max(1, end - start)
  const frame = useMotionValue(blossomFrame(clock.get() - start, duration))

  useLayoutEffect(() => {
    const from = frame.get()
    const seconds = seekExitMs / 1000
    if (!present) {
      exiting.current = true
      const animation = animate(0, 1, {
        duration: seconds,
        ease: 'linear',
        onUpdate: (t) => {
          const core = 1 - easeInOut(Math.max(0, (t - petalFadePart) / (1 - petalFadePart)))
          const fade = Math.min(1, t / petalFadePart)
          frame.set({
            level: from.level * (1 - easeInOut(t)),
            visibility: from.visibility * core,
            rotate: from.rotate,
            petals: from.petals.map(({ scale, opacity }, index) => ({
              scale,
              opacity: opacity * (1 - easeInOut(petalPhase(fade, index, edgeStagger))),
            })),
          })
        },
        onComplete: () => remove?.(),
      })
      return () => animation.stop()
    }

    // Blend the displayed shapes on a quick return, never scrub through the skipped music.
    const returning = exiting.current
    exiting.current = false
    const rotationOffset = returning ? from.rotate - (clock.get() - start) * degreesPerMs : 0
    const paint = (ms: number, weight: number) => {
      if (ms < start || ms >= end) return
      const target = blossomFrame(ms - start, duration)
      target.rotate += rotationOffset
      if (weight < 1) {
        target.level = mix(from.level, target.level, weight)
        target.visibility = mix(from.visibility, target.visibility, weight)
        target.petals.forEach((petal, index) => {
          const previous = from.petals[index]
          if (!previous) return
          petal.scale = mix(previous.scale, petal.scale, weight)
          petal.opacity = mix(previous.opacity, petal.opacity, weight)
        })
      }
      frame.set(target)
    }
    let following = !returning
    const follow = (ms: number) => {
      if (following) paint(ms, 1)
    }
    const resume = returning
      ? animate(0, 1, {
          duration: seconds,
          ease: 'easeInOut',
          onUpdate: (t) => paint(clock.get(), t),
          onComplete: () => {
            following = true
          },
        })
      : undefined
    follow(clock.get())
    const unsubscribe = clock.on('change', follow)
    return () => {
      resume?.stop()
      unsubscribe()
    }
  }, [present, remove, clock, frame, start, end, duration])

  useLayoutEffect(() => {
    const element = flower.current
    const front = foreground.current
    const back = background.current
    if (!element || !front || !back) return
    const source = new Image()
    let height = element.offsetHeight
    let density = 0
    let paintedHeight = 0
    let paintFront: ReturnType<typeof blossomPainter>
    let paintBack: ReturnType<typeof blossomPainter>
    const paint = () => {
      const current = frame.get()
      const { level, visibility } = current
      element.style.scale = String(mix(minimumScale, fullScale, level))
      element.style.opacity = String(visibility * mix(0.6, 1, level))
      paintBack?.(current)
      paintFront?.(current)
      setShift(height, level)
    }
    const resize = (size: number) => {
      if (!size) return
      height = size
      if (!source.complete || !source.naturalWidth || (paintedHeight === size && density === window.devicePixelRatio))
        return
      paintedHeight = size
      density = window.devicePixelRatio
      paintFront = blossomPainter(front, source, height, 'foreground')
      paintBack = blossomPainter(back, source, height, 'background')
      paint()
    }
    const refresh = () => resize(height)
    source.onload = refresh
    source.src = blossom
    const observer = new ResizeObserver(([entry]) => {
      if (entry) resize(entry.contentRect.height)
    })
    observer.observe(element)
    window.addEventListener('resize', refresh)
    paint()
    const unsubscribe = frame.on('change', paint)
    return () => {
      unsubscribe()
      observer.disconnect()
      window.removeEventListener('resize', refresh)
      source.onload = null
      setShift(height, 0)
    }
  }, [frame, setShift])

  const layerClass = 'pointer-events-none absolute -top-1/2 -left-1/2 size-[200%]'
  return (
    <span ref={flower} aria-hidden="true" className="relative block size-[1lh]">
      <canvas ref={background} className={layerClass} style={{ scale: backgroundScale, opacity: 0.05 }} />
      <canvas ref={foreground} className={layerClass} />
    </span>
  )
}

/** Rasterize the SVG once per size, then rotate and scale the cached top petal around its base. */
function blossomPainter(
  canvas: HTMLCanvasElement,
  source: HTMLImageElement,
  height: number,
  layerKind: 'foreground' | 'background',
) {
  const background = layerKind === 'background'
  const resolution = fullScale * window.devicePixelRatio * (background ? backgroundScale * backgroundResolution : 1)
  const side = Math.max(1, Math.ceil(height * resolution))
  const half = side / 2
  const pivot = side * gapRatio
  const angle = (step * Math.PI) / 180
  const style = getComputedStyle(canvas)
  const em = Number.parseFloat(style.fontSize) * resolution
  const color = style.color
  const petal = document.createElement('canvas')
  const layer = document.createElement('canvas')
  // A larger stamp keeps the cutouts sharp as the foreground petals turn and overshoot.
  const stampScale = background ? 1 : 2
  petal.width = petal.height = side * stampScale
  // Leave half a flower on every side for the glow.
  canvas.width = canvas.height = layer.width = layer.height = side * 2
  const stamp = petal.getContext('2d')
  const scene = layer.getContext('2d')
  const output = canvas.getContext('2d')
  if (!stamp || !scene || !output) return

  stamp.scale(stampScale, stampScale)
  stamp.translate(half, half)
  stamp.beginPath()
  stamp.moveTo(0, 0)
  stamp.arc(0, 0, half, -Math.PI / 2 - angle / 2, -Math.PI / 2 + angle / 2)
  stamp.closePath()
  stamp.clip()
  stamp.drawImage(source, -half, -half, side, side)
  stamp.globalCompositeOperation = 'destination-out'
  stamp.beginPath()
  stamp.arc(0, 0, pivot, 0, 2 * Math.PI)
  stamp.fill()
  stamp.globalCompositeOperation = 'source-in'
  stamp.fillStyle = color
  stamp.fillRect(-half, -half, side, side)

  scene.translate(side, side)
  scene.fillStyle = color
  const rotation = ((background ? -1 : 1) * Math.PI) / 180
  const baseBlur = background ? backgroundBlur : 0
  return ({ level, visibility, petals, rotate }: BlossomFrame) => {
    scene.clearRect(-side, -side, side * 2, side * 2)
    scene.beginPath()
    scene.arc(0, 0, side * coreRatio, 0, 2 * Math.PI)
    scene.fill()
    petals.forEach(({ scale, opacity }, index) => {
      if (!opacity || !scale) return
      scene.save()
      scene.rotate(angle * index + rotate * rotation)
      scene.translate(0, -pivot)
      scene.scale(scale, scale)
      scene.globalAlpha = opacity
      if (opacity < 1) scene.filter = `blur(${petalBlur(opacity) * em}px)`
      scene.drawImage(petal, -half, pivot - half, side, side)
      scene.restore()
    })
    const blur = Math.hypot(baseBlur, openingBlur(visibility)) * em
    output.clearRect(0, 0, canvas.width, canvas.height)
    output.filter = `blur(${blur}px) drop-shadow(0 0 ${glowRadius(level) * em}px color-mix(in oklab, ${color} ${glowPercent(level)}%, transparent))`
    output.drawImage(layer, 0, 0)
  }
}
