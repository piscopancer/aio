import { queryOptions, useSuspenseQuery } from '@tanstack/react-query'
import { Navigate, createFileRoute } from '@tanstack/react-router'
import type { Album, ArtistId } from '@/bindings'
import { ArtistEditDialog } from '@/components/artist-edit-dialog'
import { Cover } from '@/components/cover'
import { DownloadMoreButton } from '@/components/download-dialog'
import { AlbumCard } from '@/components/library-cards'
import { MediaGrid } from '@/components/media-card'
import { MetaStat, PageHeader, PageHeaderCoverEditButton, TrackMetaStats } from '@/components/page-header'
import { PinButton } from '@/components/pin-controls'
import { PlayButton } from '@/components/play-button'
import { PageHeaderTrackMenu } from '@/components/track-menu'
import { TrackSearchActions, useTrackSearch } from '@/components/track-search-field'
import { TrackTable, useTrackDownloads } from '@/components/track-table'
import { downloadCreditsArtist } from '@/lib/downloads'
import { trackListDuration } from '@/lib/format'
import { isMissingLibraryDetail } from '@/lib/ipc'
import { loadLibraryDetail, useLibraryDetailEditor } from '@/lib/library-detail'
import { idParam } from '@/lib/params'
import { queries } from '@/lib/query'

const artistPageQuery = (id: ArtistId) => queryOptions({ ...queries.artist(id), meta: { redirectOnMissing: 'artist' } })

export const Route = createFileRoute('/artists/$artistId')({
  params: idParam('artistId'),
  loader: ({ context, params }) =>
    loadLibraryDetail('artist', () => context.queryClient.fetchQuery(artistPageQuery(params.artistId))),
  component: ArtistPage,
})

function ArtistPage() {
  const { artistId } = Route.useParams()
  const {
    data: { artist, albums, appearsOn, tracks },
    error,
  } = useSuspenseQuery(artistPageQuery(artistId))
  const { editing, openEditor, closeEditor } = useLibraryDetailEditor(artist.id)
  const context = { kind: 'artist', id: artist.id } as const
  const downloads = useTrackDownloads((download) => downloadCreditsArtist(download, artist))
  const [query, setQuery] = useTrackSearch(context)
  const artistAlbums = [...albums, ...appearsOn]
  // an album whose files do not say what it is counts as an album
  const short = (album: Album) => album.releaseType === 'single' || album.releaseType === 'ep'

  if (isMissingLibraryDetail(error, 'artist')) return <Navigate to="/" replace />

  return (
    <>
      <PageHeader
        dragCollection={tracks.length > 0 ? context : undefined}
        eyebrow="Artist"
        title={artist.name}
        art={artist.cover}
        cover={
          <PageHeaderCoverEditButton kind="artist" onClick={openEditor}>
            <Cover src={artist.cover} kind="artist" className="size-full" />
          </PageHeaderCoverEditButton>
        }
        onTitleClick={openEditor}
        meta={
          <TrackMetaStats trackCount={artist.trackCount} durationMs={trackListDuration(tracks)}>
            <MetaStat kind="albums" value={artist.albumCount} />
          </TrackMetaStats>
        }
      >
        <PlayButton context={context} disabled={tracks.length === 0} />
        <PinButton target={{ kind: 'artist', id: artist.id }} />
        <PageHeaderTrackMenu title={artist.name} tracks={tracks} onEdit={openEditor} />
        <TrackSearchActions query={query} onQueryChange={setQuery}>
          <DownloadMoreButton
            key={`download-${artist.id}`}
            origin={{ defaultFolder: true }}
            initialSearch={{ query: artist.name }}
          />
        </TrackSearchActions>
      </PageHeader>
      {/* an album artist may have no songs of their own, only the albums below */}
      {(tracks.length > 0 || downloads.length > 0) && (
        <section className="pb-6">
          <TrackTable tracks={tracks} downloads={downloads} artistAlbums={artistAlbums} context={context} query={query} />
        </section>
      )}
      <AlbumSection title="Albums" albums={albums.filter((album) => !short(album))} showArtist={false} />
      <AlbumSection title="Singles & EPs" albums={albums.filter(short)} showArtist={false} />
      <AlbumSection title="Appears on" albums={appearsOn} showArtist />
      {editing && (
        <ArtistEditDialog key={artist.id} artist={artist} albums={artistAlbums} tracks={tracks} onClose={closeEditor} />
      )}
    </>
  )
}

/** A titled grid of albums, left out when there are none. */
function AlbumSection({ title, albums, showArtist }: { title: string; albums: readonly Album[]; showArtist: boolean }) {
  if (albums.length === 0) return null
  return (
    <section className="pb-6">
      <h2 className="px-6 pb-2 text-2xl font-bold">{title}</h2>
      <MediaGrid>
        {albums.map((album) => (
          <AlbumCard key={album.id} album={album} showArtist={showArtist} showReleaseDetails />
        ))}
      </MediaGrid>
    </section>
  )
}
