import { Disc3Icon, FolderIcon, ListMusicIcon, MicVocalIcon, Music2Icon } from 'lucide-react'
import { motion } from 'motion/react'
import type { ComponentProps, ReactElement } from 'react'
import type { AlbumId, CoverSource, Playlist } from '@/bindings'
import { useAlbumAngle } from '@/lib/album-rotation'
import { coverSrc } from '@/lib/format'
import { cn } from '@/lib/utils'

export const coverIcons = {
  album: Disc3Icon,
  artist: MicVocalIcon,
  playlist: ListMusicIcon,
  track: Music2Icon,
  folder: FolderIcon,
} as const

/** Peach light of a pinned cover, shining from the top-right corner where the pin badge sits towards the opposite one. */
const PINNED_GLOW =
  'pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_right,oklch(from_var(--primary)_calc(l+0.02)_calc(c*1.4)_h/0.85),transparent_50%)] mix-blend-screen'

/** Dark round background shared by the icons over cover artwork. */
export function CoverBadge({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      className={cn(
        'absolute flex items-center justify-center rounded-full bg-surface text-foreground shadow-md',
        className,
      )}
      {...props}
    />
  )
}

/** Artwork of a library item, or an icon of its kind when it has none; a `pinned` one glows from its top-right corner. */
export function Cover({
  src,
  kind,
  pinned = false,
  className,
}: {
  src: string | null
  kind: keyof typeof coverIcons
  pinned?: boolean
  className?: string | undefined
}) {
  const Fallback = coverIcons[kind]
  return (
    <div
      className={cn(
        'relative flex aspect-square shrink-0 items-center justify-center overflow-hidden rounded-md bg-secondary text-subtle-foreground',
        kind === 'artist' && 'rounded-full',
        className,
      )}
    >
      {src === null ? (
        <Fallback className="size-2/5" strokeWidth={1.5} />
      ) : (
        <img
          crossOrigin="anonymous"
          src={coverSrc(src)}
          alt=""
          draggable={false}
          loading="lazy"
          decoding="async"
          className="size-full object-cover"
        />
      )}
      {pinned && <span className={PINNED_GLOW} />}
    </div>
  )
}

/** A playlist's own image or a collage of artwork from its songs. */
export function PlaylistArtwork({
  playlist: { ownCover, songCovers },
  pinned = false,
  className,
}: Pick<ComponentProps<typeof Cover>, 'pinned' | 'className'> & {
  playlist: Pick<Playlist, 'ownCover' | 'songCovers'>
}) {
  if (ownCover !== null || songCovers.length === 0) {
    return <Cover src={ownCover} kind="playlist" pinned={pinned} className={className} />
  }

  return (
    <div
      className={cn(
        'relative grid aspect-square shrink-0 grid-cols-2 grid-rows-2 overflow-hidden rounded-md bg-black/50',
        className,
      )}
    >
      {songCovers.map((src) => (
        <Cover key={src} src={src} kind="track" className="size-full min-h-0 min-w-0 rounded-none bg-transparent" />
      ))}
      {pinned && <span className={PINNED_GLOW} />}
    </div>
  )
}

export function AlbumCover({
  src,
  albumId,
  pinned = false,
  className,
}: {
  src: string | null
  albumId: AlbumId | null
  pinned?: boolean
  className?: string
}) {
  return (
    <AlbumDisc pinned={pinned} className={className}>
      {src === null ? null : <AlbumArtwork key={albumId} src={src} albumId={albumId} />}
    </AlbumDisc>
  )
}

export function AlbumDisc({
  children,
  pinned = false,
  className,
}: Pick<ComponentProps<typeof Cover>, 'pinned' | 'className'> & { children: ReactElement | null }) {
  return (
    <div className={cn('relative aspect-square shrink-0 overflow-hidden rounded-full', className)}>
      <div
        className={cn(
          'absolute inset-0 bg-secondary',
          'mask-[radial-gradient(circle_closest-side,transparent_12%,var(--disc-translucent)_12%_42%,black_42%_95%,var(--disc-translucent)_95%_100%,transparent_100%)]',
          children === null ? '[--disc-translucent:black]' : '[--disc-translucent:rgb(0_0_0/50%)]',
        )}
      >
        {children}
        {pinned && <span className={PINNED_GLOW} />}
      </div>
    </div>
  )
}

function AlbumArtwork({ src, albumId }: { src: string; albumId: AlbumId | null }) {
  const angle = useAlbumAngle(albumId)
  const artwork = <Cover src={src} kind="album" className="size-full rounded-none" />
  if (angle === 0) return <div className="size-full">{artwork}</div>

  return (
    <motion.div className="size-full" style={{ rotate: angle }}>
      {artwork}
    </motion.div>
  )
}

/** Artwork of a download, from the site or from a picked file, or a track icon when there is none. */
export function SourceCover({ source, className }: { source: CoverSource | null; className?: string | undefined }) {
  if (source === null) return <Cover src={null} kind="track" className={className} />
  return (
    <img
      src={source.kind === 'web' ? source.url : coverSrc(source.path)}
      alt=""
      draggable={false}
      className={cn('aspect-square shrink-0 rounded-md object-cover', className)}
    />
  )
}
