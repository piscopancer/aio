import { CalendarDaysIcon, ClockIcon, Disc3Icon, type LucideIcon, Music2Icon } from 'lucide-react'
import type { ReactNode } from 'react'

import type { Track } from '@/bindings'
import { CoverGradient } from '@/components/cover-gradient'
import { Halftone } from '@/components/halftone'
import { Hint } from '@/components/hint'
import { Marquee } from '@/components/marquee'
import { type DragCollection, collectionDragProps } from '@/lib/dnd'
import { formatLength, plural } from '@/lib/format'
import { neutralTint } from '@/lib/tint'
import { cn } from '@/lib/utils'

export const pageHeaderCoverSize = 'clamp(7rem, 13vw, 10rem)'

/** Coloured top of a detail page, printed in halftone dots over the flowing colours of its cover, or over a gradient of `tint` without one: artwork, kind, title and a meta line, then a fading bar for actions. */
export function PageHeader({
  eyebrow,
  title,
  cover,
  dragCollection,
  art = null,
  remoteArt = null,
  meta,
  tint = neutralTint,
  inDialog = false,
  onTitleClick,
  children,
}: {
  /** Small line above the title: the kind of page, or what places it, such as where a folder is. */
  eyebrow: ReactNode
  title: string
  cover: ReactNode
  dragCollection?: DragCollection | undefined
  /** Path of the cover image, whose palette flows behind the header as it does behind the lyrics. */
  art?: string | null
  /** Artwork already loaded from an online catalog, used as a wash behind the header. */
  remoteArt?: string | null
  meta: ReactNode
  /** Colour of the gradient a header without a cover shows; neutral grey unless given. */
  tint?: string
  inDialog?: boolean
  onTitleClick?: (() => void) | undefined
  children?: ReactNode
}) {
  return (
    <div
      className="relative isolate"
      style={
        art === null
          ? {
              background: `linear-gradient(${tint}, oklch(from ${tint} calc(l * 0.55) c h) 280px, var(${inDialog ? '--card' : '--surface'}) 480px)`,
            }
          : undefined
      }
    >
      {art !== null && <CoverGradient cover={art} />}
      {remoteArt !== null && (
        <div className="pointer-events-none absolute inset-0 -z-10 overflow-hidden" aria-hidden>
          <img src={remoteArt} alt="" className="size-full scale-125 object-cover blur-3xl brightness-50" />
        </div>
      )}
      <Halftone isolated={inDialog} className={inDialog ? 'text-card' : ''} />
      <header className="flex items-end gap-5 px-6 pt-10 pb-5">
        {/* the shadow goes on the cover itself, so a round artist picture casts a round one */}
        <div
          className="shrink-0 [&>*]:size-full [&>*]:shadow-2xl [&>*]:shadow-black/50"
          style={{ width: pageHeaderCoverSize, height: pageHeaderCoverSize }}
          {...(dragCollection === undefined ? {} : collectionDragProps(dragCollection, true))}
        >
          {cover}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="flex min-w-0 text-sm font-medium">{eyebrow}</span>
          <h1
            onClick={onTitleClick}
            className="text-[clamp(1.75rem,4vw,3.5rem)] leading-[1.05] font-black tracking-tight data-[editable=true]:cursor-pointer"
            data-editable={onTitleClick !== undefined}
          >
            <Marquee play="always" className="pb-1">
              {title}
            </Marquee>
          </h1>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-foreground/80">{meta}</div>
        </div>
      </header>
      {children !== undefined && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 bg-surface/30 px-6 py-4">{children}</div>
      )}
    </div>
  )
}

export function PageHeaderCoverEditButton({
  kind,
  onClick,
  children,
}: { kind: 'album' | 'artist' | 'playlist'; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={`Edit ${kind} details`}
      className={cn(
        'block cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        kind === 'playlist' ? 'rounded-md' : 'rounded-full',
        kind === 'artist' && 'size-full overflow-hidden',
      )}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

/** What each figure of a meta line shows, and the words its tooltip spells it out in. */
const META_STATS = {
  albums: {
    icon: Disc3Icon,
    value: (count: number) => count.toLocaleString(),
    hint: (count: number) => plural(count, 'album'),
  },
  songs: {
    icon: Music2Icon,
    value: (count: number) => count.toLocaleString(),
    hint: (count: number) => plural(count, 'song'),
  },
  length: { icon: ClockIcon, value: formatLength, hint: () => 'Total length' },
  year: { icon: CalendarDaysIcon, value: String, hint: () => 'Release year' },
} as const satisfies Record<string, { icon: LucideIcon; value: (n: number) => string; hint: (n: number) => string }>

export function TrackMetaStats({
  trackCount,
  durationMs,
  children,
}: { trackCount: number; durationMs: Track['durationMs'] | null; children?: ReactNode }) {
  return (
    <span className="flex shrink-0 items-center gap-3 rounded-full bg-black/40 px-3 py-1">
      {children}
      <MetaStat kind="songs" value={trackCount} />
      {durationMs !== null && <MetaStat kind="length" value={durationMs} />}
    </span>
  )
}

/** One figure of a meta line: an icon and the number, named in full by its tooltip. */
export function MetaStat({ kind, value }: { kind: keyof typeof META_STATS; value: number }) {
  const { icon: Icon, value: show, hint } = META_STATS[kind]
  const label = hint(value)
  return (
    <Hint label={label}>
      <span aria-label={label} className="flex shrink-0 cursor-default items-center gap-1.5 tabular-nums">
        <Icon className="size-4 shrink-0" aria-hidden />
        {show(value)}
      </span>
    </Hint>
  )
}
