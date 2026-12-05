import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { DownloadIcon } from 'lucide-react'
import { ArtistLinks } from '@/components/artist-menu'
import { Cover } from '@/components/cover'
import { DownloadDialog } from '@/components/download-dialog'
import { MetaStat, MetaStats, PageHeader } from '@/components/page-header'
import { PinButton } from '@/components/pin-controls'
import { PlayButton } from '@/components/play-button'
import { TrackSearchActions, useTrackSearch } from '@/components/track-search-field'
import { TrackTable } from '@/components/track-table'
import { Button } from '@/components/ui/button'
import { releaseLabel } from '@/lib/format'
import { idParam } from '@/lib/params'
import { queries } from '@/lib/query'

export const Route = createFileRoute('/albums/$albumId')({
  params: idParam('albumId'),
  loader: ({ context, params }) => context.queryClient.ensureQueryData(queries.album(params.albumId)),
  component: AlbumPage,
})

function AlbumPage() {
  const { albumId } = Route.useParams()
  const {
    data: { album, tracks },
  } = useSuspenseQuery(queries.album(albumId))
  const context = { kind: 'album', id: album.id } as const
  const [query, setQuery] = useTrackSearch(context)
  const downloadQuery = [...album.artists.map(({ name }) => name), album.title].join(' ')

  return (
    <>
      <PageHeader
        eyebrow={releaseLabel(album)}
        title={album.title}
        art={album.cover}
        cover={<Cover src={album.cover} kind="album" />}
        meta={
          <>
            {album.artists.length > 0 && (
              <ArtistLinks artists={album.artists} className="min-w-0 font-semibold text-foreground" />
            )}
            <MetaStats>
              {album.year !== null && <MetaStat kind="year" value={album.year} />}
              <MetaStat kind="songs" value={album.trackCount} />
              <MetaStat kind="length" value={album.durationMs} />
            </MetaStats>
          </>
        }
      >
        <PlayButton context={context} />
        <PinButton target={{ kind: 'album', id: album.id }} />
        <TrackSearchActions query={query} onQueryChange={setQuery}>
          <DownloadDialog key={album.id} origin={{ defaultFolder: true }} initialSearch={{ query: downloadQuery }}>
            <Button variant="secondary">
              <DownloadIcon />
              Download more
            </Button>
          </DownloadDialog>
        </TrackSearchActions>
      </PageHeader>
      <TrackTable tracks={tracks} context={context} query={query} />
    </>
  )
}
