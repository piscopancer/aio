import { type ReactNode, use, useState } from 'react'
import type { Album, Artist } from '@/bindings'
import { EmptyLibrary } from '@/components/empty-state'
import { LibrarySearchField } from '@/components/library-search-field'
import { MediaGrid } from '@/components/media-card'
import { ScreenReaderStatus } from '@/components/ui/screen-reader-status'
import { PIN_IDLE, pinDropMarks, splitPinned, usePinReorder } from '@/lib/pins'
import { matchesFirst } from '@/lib/search'
import { cn } from '@/lib/utils'
import { ScrollContainerContext } from '@/lib/virtual'

const gridTitles = { album: 'Albums', artist: 'Artists' } as const

type GridKind = keyof typeof gridTitles
type GridCardProps = Partial<ReturnType<ReturnType<typeof usePinReorder>>> & { className: string }

export function LibraryGrid<T extends Album | Artist>({
  kind,
  items,
  createMatcher,
  renderCard,
}: {
  kind: GridKind
  items: readonly T[]
  createMatcher: (query: string) => (item: T) => boolean
  renderCard: (item: T, props: GridCardProps) => ReactNode
}) {
  const [query, setQuery] = useState('')
  const title = gridTitles[kind]
  const searchSubject = title.toLowerCase()
  const scrollElement = use(ScrollContainerContext)
  const updateQuery = (text: string) => {
    setQuery(text)
    scrollElement?.scrollTo({ top: 0 })
  }
  const { pinned, rest } = splitPinned(items)
  const cards = matchesFirst([...pinned, ...rest], createMatcher(query))
  const dragProps = usePinReorder(
    kind,
    pinned.map((item) => item.id),
    'grid',
  )

  return (
    <div className="pb-6">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-4 bg-surface px-6 pt-6 pb-4">
        <h1 className="shrink-0 text-3xl font-bold">{title}</h1>
        <LibrarySearchField label={`Search ${searchSubject}`} query={query} onQueryChange={updateQuery} />
      </header>
      {items.length === 0 ? (
        <EmptyLibrary />
      ) : (
        <>
          {!cards[0]?.match && <ScreenReaderStatus>{`No matching ${searchSubject}`}</ScreenReaderStatus>}
          <MediaGrid>
            {cards.map(({ item, match }) =>
              renderCard(item, {
                ...(item.pin !== null && dragProps(item.id, item.trackCount > 0)),
                className: cn(item.pin === null ? PIN_IDLE : pinDropMarks.grid, !match && 'opacity-35'),
              }),
            )}
          </MediaGrid>
        </>
      )}
    </div>
  )
}
