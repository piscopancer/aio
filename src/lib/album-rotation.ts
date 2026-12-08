import {
  type AnimationPlaybackControls,
  type FrameData,
  animate,
  cancelFrame,
  frame,
  motionValue,
  useReducedMotion,
} from 'motion/react'
import { useEffect } from 'react'
import { create } from 'zustand'
import type { AlbumId, PlayerState } from '@/bindings'
import { currentItem, usePlayer } from '@/lib/player'

/** One angle for each album that has played, shared by every view of its artwork. */
const useRotations = create<ReadonlyMap<AlbumId, ReturnType<typeof createRotation>>>()(() => new Map())

function createRotation() {
  const angle = motionValue(0)
  const speed = motionValue(0)
  let transition: AnimationPlaybackControls | undefined

  const advance = ({ delta }: FrameData) => {
    angle.set((angle.get() + (speed.get() * delta) / 1000) % 360)
  }

  return {
    angle,
    setSpinning(spinning: boolean) {
      transition?.stop()
      if (!spinning && speed.get() === 0) {
        cancelFrame(advance)
        return
      }

      frame.update(advance, true)
      transition = animate(speed, spinning ? 360 / 60 : 0, {
        duration: 0.8,
        ease: 'easeInOut',
        onComplete: () => {
          if (!spinning) cancelFrame(advance)
        },
      })
    },
  }
}

/** Drives the shared angles from playback, including when a cover is off screen. */
export function useAlbumPlaybackRotation() {
  const reducedMotion = useReducedMotion()
  useEffect(() => {
    if (reducedMotion) return

    let playing: AlbumId | null = null
    const sync = (state: PlayerState) => {
      const next = state.isPlaying ? (currentItem(state)?.track.albumId ?? null) : null
      if (playing === next) return

      const rotations = useRotations.getState()
      if (playing !== null) rotations.get(playing)?.setSpinning(false)
      playing = next
      if (next === null) return

      const existing = rotations.get(next)
      const rotation = existing ?? createRotation()
      if (existing === undefined) useRotations.setState(new Map(rotations).set(next, rotation), true)
      rotation.setSpinning(true)
    }

    const unsubscribe = usePlayer.subscribe(sync)
    sync(usePlayer.getState())
    return () => {
      unsubscribe()
      if (playing !== null) useRotations.getState().get(playing)?.setSpinning(false)
    }
  }, [reducedMotion])
}

export function useAlbumAngle(albumId: AlbumId | null) {
  const reducedMotion = useReducedMotion()
  const angle = useRotations((rotations) => (albumId === null ? undefined : rotations.get(albumId)?.angle))
  return reducedMotion ? 0 : (angle ?? 0)
}
