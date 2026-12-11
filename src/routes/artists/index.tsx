import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { EmptyLibrary } from '@/components/empty-state'
import { ArtistCard } from '@/components/library-cards'
import { LibraryGridSearch } from '@/components/library-grid-search'
import { MediaGrid } from '@/components/media-card'
import { PIN_IDLE, pinDropMarks, splitPinned, usePinReorder } from '@/lib/pins'
import { queries } from '@/lib/query'
import { matcher, matchesFirst } from '@/lib/search'
import { cn } from '@/lib/utils'

export const Route = createFileRoute('/artists/')({
  loader: ({ context }) => context.queryClient.ensureQueryData(queries.artists()),
  component: Artists,
})

function Artists() {
  const { data: artists } = useSuspenseQuery(queries.artists())
  const [query, setQuery] = useState('')
  const { pinned, rest } = splitPinned(artists)
  const matches = matcher(query)
  const cards = matchesFirst([...pinned, ...rest], (artist) => matches(artist.name))
  const dragProps = usePinReorder(
    'artist',
    pinned.map((item) => item.id),
    'grid',
  )
  return (
    <div className="pb-6">
      <LibraryGridSearch title="Artists" query={query} onQueryChange={setQuery} />
      {artists.length === 0 ? (
        <EmptyLibrary />
      ) : (
        <>
          {!cards[0]?.match && <p role="status" className="sr-only">No matching artists</p>}
          <MediaGrid>
            {cards.map(({ item: artist, match }) => (
              <ArtistCard
                key={artist.id}
                artist={artist}
                showCountsOnCover
                {...(artist.pin !== null && dragProps(artist.id, artist.trackCount > 0))}
                className={cn(artist.pin === null ? PIN_IDLE : pinDropMarks.grid, !match && 'opacity-35')}
              />
            ))}
          </MediaGrid>
        </>
      )}
    </div>
  )
}
