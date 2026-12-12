import { queryOptions, useSuspenseQuery } from '@tanstack/react-query'
import { Navigate, createFileRoute } from '@tanstack/react-router'
import type { AlbumId } from '@/bindings'
import { AlbumEditDialog } from '@/components/album-edit-dialog'
import { ArtistLinks } from '@/components/artist-menu'
import { AlbumCover } from '@/components/cover'
import { DownloadMoreButton } from '@/components/download-dialog'
import { MetaStat, PageHeader, PageHeaderCoverEditButton, TrackMetaStats } from '@/components/page-header'
import { PinButton } from '@/components/pin-controls'
import { PlayButton } from '@/components/play-button'
import { PageHeaderTrackMenu } from '@/components/track-menu'
import { TrackSearchActions, useTrackSearch } from '@/components/track-search-field'
import { TrackTable, useTrackDownloads } from '@/components/track-table'
import { downloadsIntoAlbum } from '@/lib/downloads'
import { releaseLabel } from '@/lib/format'
import { isMissingLibraryDetail } from '@/lib/ipc'
import { loadLibraryDetail, useLibraryDetailEditor } from '@/lib/library-detail'
import { idParam } from '@/lib/params'
import { queries } from '@/lib/query'

const albumPageQuery = (id: AlbumId) => queryOptions({ ...queries.album(id), meta: { redirectOnMissing: 'album' } })

export const Route = createFileRoute('/albums/$albumId')({
  params: idParam('albumId'),
  loader: ({ context, params }) =>
    loadLibraryDetail('album', () => context.queryClient.fetchQuery(albumPageQuery(params.albumId))),
  component: AlbumPage,
})

function AlbumPage() {
  const { albumId } = Route.useParams()
  const {
    data: { album, tracks },
    error,
  } = useSuspenseQuery(albumPageQuery(albumId))
  const { editing, openEditor, closeEditor } = useLibraryDetailEditor(album.id)
  const context = { kind: 'album', id: album.id } as const
  const downloads = useTrackDownloads((download) => downloadsIntoAlbum(download, album))
  const [query, setQuery] = useTrackSearch(context)
  const downloadQuery = [...album.artists.map(({ name }) => name), album.title].join(' ')

  if (isMissingLibraryDetail(error, 'album')) return <Navigate to="/" replace />

  return (
    <>
      <PageHeader
        dragCollection={tracks.length > 0 ? context : undefined}
        eyebrow={releaseLabel(album)}
        title={album.title}
        art={album.cover}
        cover={
          <PageHeaderCoverEditButton kind="album" onClick={openEditor}>
            <AlbumCover src={album.cover} albumId={album.id} className="size-full" />
          </PageHeaderCoverEditButton>
        }
        onTitleClick={openEditor}
        meta={
          <>
            {album.artists.length > 0 && (
              <ArtistLinks artists={album.artists} className="min-w-0 font-semibold text-foreground" />
            )}
            <TrackMetaStats trackCount={album.trackCount} durationMs={album.durationMs}>
              {album.year !== null && <MetaStat kind="year" value={album.year} />}
            </TrackMetaStats>
          </>
        }
      >
        <PlayButton context={context} />
        <PinButton target={{ kind: 'album', id: album.id }} />
        <PageHeaderTrackMenu title={album.title} tracks={tracks} onEdit={openEditor} />
        <TrackSearchActions query={query} onQueryChange={setQuery}>
          <DownloadMoreButton
            key={album.id}
            origin={{ defaultFolder: true }}
            initialSearch={{ query: downloadQuery }}
          />
        </TrackSearchActions>
      </PageHeader>
      <TrackTable tracks={tracks} downloads={downloads} context={context} query={query} />
      {editing && <AlbumEditDialog key={album.id} album={album} onClose={closeEditor} />}
    </>
  )
}
