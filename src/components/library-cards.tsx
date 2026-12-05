import { Link } from '@tanstack/react-router'
import { type ComponentProps, memo } from 'react'
import type { Album, Artist, PlaybackContext, Playlist, Track } from '@/bindings'
import { AlbumMenu } from '@/components/album-menu'
import { ArtistLinkList, ArtistMenu } from '@/components/artist-menu'
import { Count, Counts } from '@/components/count'
import { Cover, CoverBadge, coverIcons } from '@/components/cover'
import { Hint } from '@/components/hint'
import { MediaCard, cardLinkClass } from '@/components/media-card'
import { PlaylistMenu } from '@/components/playlist-menu'
import { TrackMenu } from '@/components/track-menu'
import { releaseLabel } from '@/lib/format'
import { useLocateTrack } from '@/lib/locate'

/** Props a card passes on to its root, such as drag handlers of a pinned card. */
type CardProps = Omit<
  ComponentProps<typeof MediaCard>,
  'cover' | 'title' | 'subtitle' | 'context' | 'link' | 'pinned'
> & {
  showType?: boolean
}

const cardTypeLabels = { album: 'Album', artist: 'Artist', playlist: 'Playlist', track: 'Song' } as const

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
  showType,
  ...props
}: { album: Album; showArtist?: boolean } & CardProps) {
  const credit =
    showArtist && album.artists.length > 0 ? (
      <span className="relative z-10">
        <ArtistLinkList artists={album.artists} />
      </span>
    ) : (
      releaseLabel(album)
    )
  return (
    <AlbumMenu albumId={album.id}>
      <MediaCard
        {...props}
        pinned={album.pin !== null}
        cover={<Cover src={album.cover} kind="album" pinned={album.pin !== null} />}
        title={album.title}
        subtitle={
          album.year === null ? (
            credit
          ) : (
            <>
              {album.year} • {credit}
            </>
          )
        }
        context={{ kind: 'album', id: album.id }}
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
  return (
    <PlaylistMenu playlist={playlist}>
      <MediaCard
        {...props}
        pinned={playlist.pin !== null}
        cover={<Cover src={playlist.cover} kind="playlist" pinned={playlist.pin !== null} />}
        title={playlist.name}
        subtitle={
          <Counts>
            <Count kind="songs" value={playlist.trackCount} />
          </Counts>
        }
        context={{ kind: 'playlist', id: playlist.id }}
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
export const ArtistCard = memo(function ArtistCard({ artist, showType, ...props }: { artist: Artist } & CardProps) {
  return (
    <ArtistMenu artistId={artist.id}>
      <MediaCard
        {...props}
        pinned={artist.pin !== null}
        cover={<Cover src={artist.cover} kind="artist" pinned={artist.pin !== null} />}
        title={artist.name}
        subtitle={
          <Counts>
            {artist.albumCount > 0 && <Count kind="albums" value={artist.albumCount} />}
            <Count kind="songs" value={artist.trackCount} />
          </Counts>
        }
        context={{ kind: 'artist', id: artist.id }}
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
        cover={<Cover src={track.cover} kind="track" />}
        title={track.title}
        subtitle={
          // above the card's link, so each name opens its artist
          <span className="relative z-10">
            <ArtistLinkList artists={track.artists} />
          </span>
        }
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
