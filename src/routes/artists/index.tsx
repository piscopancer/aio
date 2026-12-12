import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ArtistCard } from '@/components/library-cards'
import { LibraryGrid } from '@/components/library-grid'
import { queries } from '@/lib/query'
import { matcher } from '@/lib/search'

export const Route = createFileRoute('/artists/')({
  loader: ({ context }) => context.queryClient.ensureQueryData(queries.artists()),
  component: Artists,
})

function Artists() {
  const { data: artists } = useSuspenseQuery(queries.artists())
  return (
    <LibraryGrid
      kind="artist"
      items={artists}
      createMatcher={(query) => {
        const matches = matcher(query)
        return (artist) => matches(artist.name)
      }}
      renderCard={(artist, props) => <ArtistCard key={artist.id} artist={artist} showCountsOnCover {...props} />}
    />
  )
}
