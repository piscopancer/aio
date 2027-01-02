import { Link, useNavigate } from '@tanstack/react-router'
import { MicVocalIcon } from 'lucide-react'
import { type ComponentProps, Fragment, type MouseEvent, type ReactNode, useContext } from 'react'
import type { ArtistId, ArtistName } from '@/bindings'
import { CollectionContextMenu } from '@/components/collection-context-menu'
import { Marquee, MarqueeCopyContext } from '@/components/marquee'
import { ContextMenuItem } from '@/components/ui/context-menu'

/** Right-click menu of an artist name; it wins over the menu of the row the name sits in. */
export function ArtistMenu({ artistId, children }: { artistId: ArtistId; children: ReactNode }) {
  return (
    <CollectionContextMenu
      trigger={children}
      context={{ kind: 'artist', id: artistId }}
      nested
      beforePin={<GoToArtistMenuItem artistId={artistId} />}
    />
  )
}

export function GoToArtistMenuItem({ artistId }: { artistId: ArtistId }) {
  const navigate = useNavigate()
  return (
    <ContextMenuItem onSelect={() => navigate({ to: '/artists/$artistId', params: { artistId } })}>
      <MicVocalIcon />
      Go to artist
    </ContextMenuItem>
  )
}

/** The credited artists of a song as comma-separated links to their pages, each with its own right-click menu, on one
 * line that runs as a marquee when it does not fit, as `play` says; a song credited to nobody has no such line. */
export function ArtistLinks({
  artists,
  play,
  className,
  onNavigate,
}: {
  artists: readonly ArtistName[]
  play?: ComponentProps<typeof Marquee>['play']
  className?: string
  onNavigate?: (() => void) | undefined
}) {
  if (artists.length === 0) return null
  return (
    <Marquee play={play} className={className} interactiveCopy>
      <ArtistLinkList artists={artists} onNavigate={onNavigate} />
    </Marquee>
  )
}

/** The links of `ArtistLinks` alone, for a line that already runs as a marquee. */
export function ArtistLinkList({
  artists,
  onNavigate,
}: {
  artists: readonly ArtistName[]
  onNavigate?: ((event: MouseEvent<HTMLAnchorElement>, artistId: ArtistId) => void) | undefined
}) {
  const repeated = useContext(MarqueeCopyContext)
  return artists.map((artist, index) => (
    <Fragment key={artist.id}>
      {index > 0 && ', '}
      <ArtistMenu artistId={artist.id}>
        <Link
          to="/artists/$artistId"
          params={{ artistId: artist.id }}
          tabIndex={repeated ? -1 : undefined}
          className="hover:text-foreground hover:underline"
          onClick={onNavigate && ((event) => onNavigate(event, artist.id))}
        >
          {artist.name}
        </Link>
      </ArtistMenu>
    </Fragment>
  ))
}
