import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { EmptyLibrary } from '@/components/empty-state'
import { AlbumCard } from '@/components/library-cards'
import { LibraryGridSearch } from '@/components/library-grid-search'
import { MediaGrid } from '@/components/media-card'
import { PIN_IDLE, pinDropMarks, splitPinned, usePinReorder } from '@/lib/pins'
import { queries } from '@/lib/query'
import { albumMatcher, matchesFirst } from '@/lib/search'
import { cn } from '@/lib/utils'

export const Route = createFileRoute('/albums/')({
  loader: ({ context }) => context.queryClient.ensureQueryData(queries.albums()),
  component: Albums,
})

function Albums() {
  const { data: albums } = useSuspenseQuery(queries.albums())
  const [query, setQuery] = useState('')
  const { pinned, rest } = splitPinned(albums)
  const cards = matchesFirst([...pinned, ...rest], albumMatcher(query))
  const dragProps = usePinReorder(
    'album',
    pinned.map((item) => item.id),
    'grid',
  )
  return (
    <div className="pb-6">
      <LibraryGridSearch title="Albums" query={query} onQueryChange={setQuery} />
      {albums.length === 0 ? (
        <EmptyLibrary />
      ) : (
        <>
          {!cards[0]?.match && <p role="status" className="sr-only">No matching albums</p>}
          <MediaGrid>
            {cards.map(({ item: album, match }) => (
              <AlbumCard
                key={album.id}
                album={album}
                showReleaseDetails
                {...(album.pin !== null && dragProps(album.id, album.trackCount > 0))}
                className={cn(album.pin === null ? PIN_IDLE : pinDropMarks.grid, !match && 'opacity-35')}
              />
            ))}
          </MediaGrid>
        </>
      )}
    </div>
  )
}
