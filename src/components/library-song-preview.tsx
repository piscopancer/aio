import { useQuery } from '@tanstack/react-query'
import { CheckIcon } from 'lucide-react'
import { type ComponentProps, type FocusEvent, type PointerEvent, type ReactElement, useEffect, useRef, useState } from 'react'
import type { Track } from '@/bindings'
import { Cover } from '@/components/cover'
import { JumpToTrackButton } from '@/components/jump-to-track-button'
import { OverlayBadge } from '@/components/overlay-badge'
import { PlayerTrackText } from '@/components/player-track-text'
import { trackRowCoverClass, trackRowStyle } from '@/components/track-row-layout'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { credit } from '@/lib/format'
import { trackLocationContext, useLocateTrack } from '@/lib/locate'
import { queries } from '@/lib/query'

const likelyLabel = 'Most likely already present in your library.'
export const likelyLibraryRowClass = 'bg-foreground/5'

export function LibrarySongBadge({ children, ...props }: Omit<ComponentProps<'span'>, 'className'>) {
  return (
    <span {...props} className="relative z-10 inline-flex shrink-0">
      {children}
      <OverlayBadge
        layout="icon"
        role="img"
        aria-label={likelyLabel}
        className="-top-1 -right-1 z-20 size-4"
      >
        <CheckIcon aria-hidden="true" className="size-2.5" strokeWidth={3} />
      </OverlayBadge>
    </span>
  )
}

export function LibrarySongPreview({
  tracks,
  children,
  onLocate,
  anchorToDownload = false,
}: {
  tracks: readonly Track[]
  children: ReactElement
  onLocate?: (() => void) | undefined
  anchorToDownload?: boolean
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const schedule = (show: boolean) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(show), show ? 400 : 220)
  }
  const inside = (target: EventTarget | null) =>
    target instanceof Node && (anchor.current?.contains(target) || content.current?.contains(target))
  const onPointerLeave = (event: PointerEvent) => {
    if (!inside(event.relatedTarget) && !content.current?.contains(document.activeElement)) schedule(false)
  }
  const onBlur = (event: FocusEvent) => {
    if (!inside(event.relatedTarget)) schedule(false)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(show) => {
        clearTimeout(timer.current)
        setOpen(show)
      }}
    >
      <PopoverAnchor
        asChild
        ref={(element) => {
          anchor.current = element
        }}
        onPointerEnter={(event) => {
          if (event.pointerType !== 'touch') schedule(true)
        }}
        onPointerLeave={onPointerLeave}
        onFocus={anchorToDownload ? undefined : () => schedule(true)}
        onBlur={onBlur}
      >
        {children}
      </PopoverAnchor>
      <PopoverContent
        ref={content}
        data-library-song-preview
        aria-label={likelyLabel}
        align={anchorToDownload ? 'end' : 'center'}
        side="top"
        sideOffset={4}
        className="pointer-events-auto! z-60 w-80 max-w-(--radix-popover-content-available-width) border px-3 py-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (inside(event.target)) event.preventDefault()
        }}
        onPointerEnter={() => clearTimeout(timer.current)}
        onPointerLeave={onPointerLeave}
        onBlur={onBlur}
      >
        <LibrarySongPreviewContent tracks={tracks} onLocate={onLocate} />
      </PopoverContent>
    </Popover>
  )
}

function LibrarySongPreviewContent({
  tracks,
  onLocate,
}: {
  tracks: readonly Track[]
  onLocate: (() => void) | undefined
}) {
  const { data: folders = [] } = useQuery(queries.folders())
  const locate = useLocateTrack()
  return (
    <>
      <ul className="flex max-h-60 flex-col gap-2 overflow-y-auto">
        {tracks.map((track) => (
          <li key={track.id} className="flex min-w-0 shrink-0 items-center gap-3" style={trackRowStyle}>
            <Cover src={track.cover} kind="track" className={trackRowCoverClass} />
            <PlayerTrackText title={track.title} artists={credit(track.artists)} className="flex-1" />
            <JumpToTrackButton
              type="button"
              aria-label={`Jump to ${track.title}`}
              contentClassName="z-70"
              onClick={() => {
                onLocate?.()
                locate(trackLocationContext(track, folders), track.id, { replace: onLocate === undefined })
              }}
            />
          </li>
        ))}
      </ul>
    </>
  )
}
