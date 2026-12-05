import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { GenreArtwork } from '@/components/genre-artwork'
import { MetaStat, MetaStats, PageHeader } from '@/components/page-header'
import { PlayButton } from '@/components/play-button'
import { TrackSearchActions, useTrackSearch } from '@/components/track-search-field'
import { TrackTable } from '@/components/track-table'
import { totalDuration } from '@/lib/format'
import { queries } from '@/lib/query'

export const Route = createFileRoute('/genres/$genreName')({
  loader: ({ context, params }) =>
    Promise.all([
      context.queryClient.ensureQueryData(queries.genres()),
      context.queryClient.ensureQueryData(queries.genreTracks(params.genreName)),
    ]),
  component: GenrePage,
})

function GenrePage() {
  const { genreName } = Route.useParams()
  const { data: genre } = useSuspenseQuery({
    ...queries.genres(),
    select: (genres) => genres.find(({ name }) => name === genreName),
  })
  const { data: tracks } = useSuspenseQuery(queries.genreTracks(genreName))
  const context = { kind: 'genre', name: genreName } as const
  const [query, setQuery] = useTrackSearch(context)
  const covers = genre?.covers ?? []

  return (
    <>
      <PageHeader
        eyebrow="Genre"
        title={genreName}
        art={covers[0] ?? null}
        cover={<GenreArtwork covers={covers} />}
        meta={
          <MetaStats>
            <MetaStat kind="songs" value={tracks.length} />
            {tracks.length > 0 && <MetaStat kind="length" value={totalDuration(tracks)} />}
          </MetaStats>
        }
      >
        <PlayButton context={context} disabled={tracks.length === 0} />
        <TrackSearchActions query={query} onQueryChange={setQuery} />
      </PageHeader>
      {tracks.length > 0 ? (
        <TrackTable tracks={tracks} context={context} query={query} />
      ) : (
        <p className="px-6 py-6 text-muted-foreground">No songs in this genre.</p>
      )}
    </>
  )
}
