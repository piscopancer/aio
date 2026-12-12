import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { AlbumCard } from '@/components/library-cards'
import { LibraryGrid } from '@/components/library-grid'
import { queries } from '@/lib/query'
import { albumMatcher } from '@/lib/search'

export const Route = createFileRoute('/albums/')({
  loader: ({ context }) => context.queryClient.ensureQueryData(queries.albums()),
  component: Albums,
})

function Albums() {
  const { data: albums } = useSuspenseQuery(queries.albums())
  return (
    <LibraryGrid
      kind="album"
      items={albums}
      createMatcher={albumMatcher}
      renderCard={(album, props) => <AlbumCard key={album.id} album={album} showReleaseDetails {...props} />}
    />
  )
}
