import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowDownAZIcon, ArrowDownWideNarrowIcon, Music2Icon } from 'lucide-react'
import { useState } from 'react'
import type { Folder, HomeEntry, PlaybackContext } from '@/bindings'
import { Count } from '@/components/count'
import { EmptyLibrary } from '@/components/empty-state'
import { GenreArtwork } from '@/components/genre-artwork'
import { AlbumCard, ArtistCard, PlaylistCard, TrackCard } from '@/components/library-cards'
import { LibrarySearchField } from '@/components/library-search-field'
import { CardRow, MediaCard, cardLinkClass } from '@/components/media-card'
import { OverlayBadge } from '@/components/overlay-badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { collectionDragProps } from '@/lib/dnd'
import { trackLocationContext } from '@/lib/locate'
import { queries } from '@/lib/query'
import { matcher, matchesFirst } from '@/lib/search'
import { cn } from '@/lib/utils'

export const Route = createFileRoute('/')({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(queries.tracks()),
      context.queryClient.ensureQueryData(queries.home()),
      context.queryClient.ensureQueryData(queries.folders()),
      context.queryClient.ensureQueryData(queries.genres()),
    ]),
  component: Home,
})

/** What the song cards of each section play from, kept whole so the memoized cards keep it across renders. */
const recentContext = { kind: 'recent' } as const satisfies PlaybackContext
const addedContext = { kind: 'added' } as const satisfies PlaybackContext

/** The page the app opens on, gathering what is most likely wanted next. */
function Home() {
  const { data: hasTracks } = useSuspenseQuery({ ...queries.tracks(), select: (tracks) => tracks.length > 0 })
  const { data: folders } = useSuspenseQuery(queries.folders())
  const { data: home } = useSuspenseQuery({
    ...queries.home(),
    select: ({ recent, added }) => ({
      recent,
      added: added.map((track): HomeEntry => ({ kind: 'track', track })),
    }),
  })

  if (!hasTracks) {
    return (
      <div className="py-6">
        <EmptyLibrary />
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-8 py-6">
      <HomeSection title="Recently played" context={recentContext} entries={home.recent} folders={folders} />
      <HomeSection title="Recently added" context={addedContext} entries={home.added} folders={folders} />
      <HomeGenres />
    </div>
  )
}

const GENRE_ORDERS = [
  { key: 'count', label: 'Most songs', icon: Music2Icon },
  { key: 'name', label: 'Alphabetical', icon: ArrowDownAZIcon },
] as const

function HomeGenres() {
  const { data: genres } = useSuspenseQuery(queries.genres())
  const [order, setOrder] = useState<(typeof GENRE_ORDERS)[number]['key']>('count')
  const [query, setQuery] = useState('')
  const orderLabel = order === 'count' ? GENRE_ORDERS[0].label : GENRE_ORDERS[1].label
  const sorted = genres.toSorted(
    (a, b) => (order === 'count' ? b.trackCount - a.trackCount : 0) || a.name.localeCompare(b.name),
  )
  const matches = matcher(query)
  const cards = matchesFirst(sorted, ({ name }) => matches(name))

  if (sorted.length === 0) return null

  return (
    <section>
      {!cards[0]?.match && (
        <p role="status" className="sr-only">
          No matching genres
        </p>
      )}
      <CardRow
        header={<h2 className="text-3xl font-bold">Genres</h2>}
        scrollResetKey={`${order}:${query}`}
        actions={
          <div className="mr-3 flex min-w-0 items-center gap-3">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button aria-label={`Sort genres: ${orderLabel}`} variant="secondary">
                  <ArrowDownWideNarrowIcon />
                  {orderLabel}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {GENRE_ORDERS.map(({ key, label, icon: Icon }) => (
                  <DropdownMenuItem
                    key={key}
                    className={key === order ? 'bg-accent' : 'focus:bg-foreground/5'}
                    onSelect={() => setOrder(key)}
                  >
                    <Icon className={cn(key === order && 'text-foreground')} />
                    {label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <LibrarySearchField label="Search genres" query={query} onQueryChange={setQuery} />
          </div>
        }
      >
        {cards.map(({ item: { name, trackCount, covers }, match }) => {
          const context = { kind: 'genre', name } as const satisfies PlaybackContext
          return (
            <MediaCard
              key={name}
              {...collectionDragProps(context, trackCount > 0)}
              className={cn(!match && 'opacity-35')}
              context={context}
              title={name}
              cover={<GenreArtwork covers={covers} />}
              subtitle={null}
              coverDetails={
                <OverlayBadge placement="top-left" className="z-10">
                  <Count kind="songs" value={trackCount} />
                </OverlayBadge>
              }
              link={
                <Link to="/genres/$genreName" params={{ genreName: name }} aria-label={name} className={cardLinkClass} />
              }
            />
          )
        })}
      </CardRow>
    </section>
  )
}

/** One section of the home page as one row of cards; its songs play from `context`, in the order of the section. */
function HomeSection({
  title,
  context,
  entries,
  folders,
}: {
  title: string
  context: PlaybackContext
  entries: HomeEntry[]
  folders: readonly Folder[]
}) {
  if (entries.length === 0) return null
  return (
    <section>
      <CardRow header={<h2 className="text-3xl font-bold">{title}</h2>}>
        {entries.map((entry) => (
          <HomeCard key={entryKey(entry)} entry={entry} context={context} folders={folders} />
        ))}
      </CardRow>
    </section>
  )
}

function HomeCard({ entry, context, folders }: { entry: HomeEntry; context: PlaybackContext; folders: readonly Folder[] }) {
  switch (entry.kind) {
    case 'track':
      return (
        <TrackCard
          track={entry.track}
          context={context}
          location={trackLocationContext(entry.track, folders)}
          describeType
        />
      )
    case 'album':
      return <AlbumCard album={entry.album} showReleaseDetails describeType />
    case 'artist':
      return <ArtistCard artist={entry.artist} showCountsOnCover describeType />
    case 'playlist':
      return <PlaylistCard playlist={entry.playlist} describeType />
    default:
      return entry satisfies never
  }
}

/** Kind and id, unique across the kinds a section mixes. */
function entryKey(entry: HomeEntry) {
  switch (entry.kind) {
    case 'track':
      return `track:${entry.track.id}`
    case 'album':
      return `album:${entry.album.id}`
    case 'artist':
      return `artist:${entry.artist.id}`
    case 'playlist':
      return `playlist:${entry.playlist.id}`
    default:
      return entry satisfies never
  }
}
