import { Link } from '@tanstack/react-router'
import { CalendarDaysIcon } from 'lucide-react'
import { type ComponentProps, memo, type ReactNode } from 'react'
import type { Album, Artist, PlaybackContext, Playlist, Track } from '@/bindings'
import { AlbumMenu } from '@/components/album-menu'
import { ArtistLinkList, ArtistMenu } from '@/components/artist-menu'
import { ArtistCounts, Count, Counts } from '@/components/count'
import { AlbumCover, Cover, CoverBadge, PlaylistArtwork, coverIcons } from '@/components/cover'
import { Hint } from '@/components/hint'
import { MediaCard, cardLinkClass } from '@/components/media-card'
import { PlaylistMenu } from '@/components/playlist-menu'
import { TrackMenu } from '@/components/track-menu'
import { collectionDragProps, trackDragProps } from '@/lib/dnd'
import { releaseLabel } from '@/lib/format'
import { useLocateTrack } from '@/lib/locate'

/** Props a card passes on to its root, such as drag handlers of a pinned card. */
type CardProps = Omit<
  ComponentProps<typeof MediaCard>,
  'cover' | 'coverDetails' | 'title' | 'subtitle' | 'interactiveSubtitle' | 'context' | 'link' | 'pinned'
> & {
  showType?: boolean
}

const cardTypeLabels = { album: 'Album', artist: 'Artist', playlist: 'Playlist', track: 'Song' } as const
const coverDetailPositions = {
  top: 'top-(--cover-control-inset)',
  bottom: 'bottom-(--cover-control-inset)',
} as const

/** A statistic in one of the left corners of the card cover. */
export function CardCoverDetail({ position, children }: { position: keyof typeof coverDetailPositions; children: ReactNode }) {
  return (
    <CoverBadge className={`pointer-events-none left-(--cover-control-inset) z-10 h-6 gap-1 px-2 text-xs tabular-nums ${coverDetailPositions[position]}`}>
      {children}
    </CoverBadge>
  )
}

/** Sits inside the overlay so the badge can show a tooltip and still act as part of the card link. */
function CardTypeBadge({ kind }: { kind: keyof typeof cardTypeLabels }) {
  const Icon = coverIcons[kind]
  return (
    <Hint label={cardTypeLabels[kind]}>
      <CoverBadge className="top-4.5 left-4.5 size-6">
        <Icon aria-hidden="true" className="size-3.5" />
      </CoverBadge>
    </Hint>
  )
}

/** Card of an album in a grid; memoized, as grids hold every album and a pin or an edit of one album would otherwise render all of them. */
export const AlbumCard = memo(function AlbumCard({
  album,
  showArtist = true,
  showReleaseDetails = false,
  showType,
  ...props
}: { album: Album; showArtist?: boolean; showReleaseDetails?: boolean } & CardProps) {
  const context = { kind: 'album', id: album.id } as const satisfies PlaybackContext
  const hasArtistCredit = showArtist && album.artists.length > 0
  const credit =
    hasArtistCredit ? (
      <ArtistLinkList artists={album.artists} />
    ) : album.releaseType === null || album.releaseType === 'album' ? null : releaseLabel(album)
  return (
    <AlbumMenu albumId={album.id}>
      <MediaCard
        {...props}
        {...collectionDragProps(context, album.trackCount > 0, props)}
        pinned={album.pin !== null}
        cover={<AlbumCover src={album.cover} albumId={album.id} pinned={album.pin !== null} />}
        title={album.title}
        interactiveSubtitle={hasArtistCredit}
        subtitle={
          showReleaseDetails || album.year === null ? (
            credit
          ) : (
            <>
              {album.year}
              {credit !== null && <> • {credit}</>}
            </>
          )
        }
        coverDetails={
          showReleaseDetails ? (
            <>
              <CardCoverDetail position="top">
                <Count kind="songs" value={album.trackCount} />
              </CardCoverDetail>
              {album.year !== null && (
                <CardCoverDetail position="bottom">
                  <CalendarDaysIcon className="size-3.5 shrink-0" aria-hidden />
                  {album.year}
                </CardCoverDetail>
              )}
            </>
          ) : null
        }
        context={context}
        link={
          <Link
            to="/albums/$albumId"
            params={{ albumId: album.id }}
            aria-label={album.title}
            aria-description={showType ? cardTypeLabels.album : undefined}
            className={cardLinkClass}
          >
            {showType && <CardTypeBadge kind="album" />}
          </Link>
        }
      />
    </AlbumMenu>
  )
})

/** Card of a playlist in a grid, with the same menu as its entry in the sidebar; memoized for the same reason as `AlbumCard`. */
export const PlaylistCard = memo(function PlaylistCard({
  playlist,
  showType,
  ...props
}: { playlist: Playlist } & CardProps) {
  const context = { kind: 'playlist', id: playlist.id } as const satisfies PlaybackContext
  return (
    <PlaylistMenu playlist={playlist}>
      <MediaCard
        {...props}
        {...collectionDragProps(context, playlist.trackCount > 0, props)}
        pinned={playlist.pin !== null}
        cover={<PlaylistArtwork playlist={playlist} pinned={playlist.pin !== null} />}
        title={playlist.name}
        subtitle={
          <Counts>
            <Count kind="songs" value={playlist.trackCount} />
          </Counts>
        }
        context={context}
        link={
          <Link
            to="/playlists/$playlistId"
            params={{ playlistId: playlist.id }}
            aria-label={playlist.name}
            aria-description={showType ? cardTypeLabels.playlist : undefined}
            className={cardLinkClass}
          >
            {showType && <CardTypeBadge kind="playlist" />}
          </Link>
        }
      />
    </PlaylistMenu>
  )
})

/** Card of an artist in a grid; memoized for the same reason as `AlbumCard`. */
export const ArtistCard = memo(function ArtistCard({
  artist,
  showType,
  showCountsOnCover = false,
  ...props
}: { artist: Artist; showCountsOnCover?: boolean } & CardProps) {
  const context = { kind: 'artist', id: artist.id } as const satisfies PlaybackContext
  return (
    <ArtistMenu artistId={artist.id}>
      <MediaCard
        {...props}
        {...collectionDragProps(context, artist.trackCount > 0, props)}
        pinned={artist.pin !== null}
        cover={<Cover src={artist.cover} kind="artist" pinned={artist.pin !== null} />}
        title={artist.name}
        subtitle={showCountsOnCover ? null : <ArtistCounts artist={artist} />}
        coverDetails={
          showCountsOnCover ? (
            <>
              <CardCoverDetail position="top">
                <Count kind="songs" value={artist.trackCount} />
              </CardCoverDetail>
              {artist.albumCount > 0 && (
                <CardCoverDetail position="bottom">
                  <Count kind="albums" value={artist.albumCount} />
                </CardCoverDetail>
              )}
            </>
          ) : null
        }
        context={context}
        link={
          <Link
            to="/artists/$artistId"
            params={{ artistId: artist.id }}
            aria-label={artist.name}
            aria-description={showType ? cardTypeLabels.artist : undefined}
            className={cardLinkClass}
          >
            {showType && <CardTypeBadge kind="artist" />}
          </Link>
        }
      />
    </ArtistMenu>
  )
})

/** The song card opens its location. Its play button starts the song from `context`. */
export const TrackCard = memo(function TrackCard({
  track,
  context,
  location,
  showType,
  ...props
}: { track: Track; context: PlaybackContext; location: PlaybackContext } & CardProps) {
  const locate = useLocateTrack()
  return (
    <TrackMenu track={track} context={context}>
      <MediaCard
        {...props}
        {...(track.presence === 'present' ? trackDragProps(track, () => [track]) : {})}
        cover={<Cover src={track.cover} kind="track" />}
        title={track.title}
        interactiveSubtitle={track.artists.length > 0}
        subtitle={<ArtistLinkList artists={track.artists} />}
        context={context}
        trackId={track.id}
        link={
          <button
            type="button"
            aria-label={track.title}
            aria-description={showType ? cardTypeLabels.track : undefined}
            className={cardLinkClass}
            onClick={() => locate(location, track.id)}
          >
            {showType && <CardTypeBadge kind="track" />}
          </button>
        }
      />
    </TrackMenu>
  )
})
