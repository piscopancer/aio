import { useMutation, useQuery } from '@tanstack/react-query'
import { ClockIcon, ListPlusIcon } from 'lucide-react'
import { type MouseEvent, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { Playlist, Track, TrackId } from '@/bindings'
import { PlaylistSongResultRow } from '@/components/found-song-row'
import { LibrarySearchField } from '@/components/library-search-field'
import { playlistPickerColumns, trackRowHeight } from '@/components/track-row-layout'
import { TrackSortHeader } from '@/components/track-table-cells'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { plural } from '@/lib/format'
import { stopPreview } from '@/lib/preview'
import { mutations, queries } from '@/lib/query'
import { matchesFirst, trackMatcher } from '@/lib/search'
import { SEARCH_KEYS } from '@/lib/shortcuts'
import { emptyTrackSelection, selectAllTracks, selectTrack } from '@/lib/track-selection'
import { type TrackSort, type TrackSortKey, nextTrackSort, sortTracks } from '@/lib/track-sort'
import { cn } from '@/lib/utils'
import { useListVirtualizer } from '@/lib/virtual'

export function AddPlaylistSongsDialog({ playlist, tracks }: { playlist: Playlist; tracks: Track[] }) {
  const add = useMutation(mutations.addToPlaylist())

  return (
    <AddSongsDialog
      tracks={tracks}
      pending={add.isPending}
      onAdd={(trackIds, onSuccess) => add.mutate({ id: playlist.id, name: playlist.name, trackIds }, { onSuccess })}
    />
  )
}

export function AddGenreSongsDialog({ name, tracks }: { name: string; tracks: Track[] }) {
  const add = useMutation(mutations.addToGenre())

  return (
    <AddSongsDialog
      tracks={tracks}
      pending={add.isPending}
      onAdd={(trackIds, onSuccess) => {
        stopPreview('playlist-picker')
        add.mutate({ name, trackIds }, { onSuccess })
      }}
    />
  )
}

function AddSongsDialog({
  tracks,
  pending,
  onAdd,
}: {
  tracks: Track[]
  pending: boolean
  onAdd: (trackIds: TrackId[], onSuccess: () => void) => void
}) {
  const [open, setOpen] = useState(false)

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant={tracks.length === 0 ? 'default' : 'secondary'} disabled={pending}>
          <ListPlusIcon />
          Add
        </Button>
      </DialogTrigger>
      {open && (
        <SongPicker
          tracks={tracks}
          pending={pending}
          onAdd={(trackIds) => onAdd(trackIds, () => setOpen(false))}
        />
      )}
    </Dialog>
  )
}

function SongPicker({
  tracks,
  pending,
  onAdd,
}: { tracks: Track[]; pending: boolean; onAdd: (ids: TrackId[]) => void }) {
  const [query, setQuery] = useState('')
  const [selection, setSelection] = useState(emptyTrackSelection)
  const [sort, setSort] = useState<TrackSort>()
  const deferredQuery = useDeferredValue(query)
  const searchRef = useRef<HTMLInputElement>(null)
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const library = useQuery({ ...queries.tracksWithFileCreationTimes(), meta: { inline: true } })
  const available = useMemo(() => {
    const existing = new Set(tracks.map((track) => track.id))
    return (library.data ?? []).filter((track) => track.presence === 'present' && !existing.has(track.id))
  }, [library.data, tracks])
  const availableIds = useMemo(() => new Set(available.map((track) => track.id)), [available])
  const selectedIds = useMemo(
    () => Array.from(selection.ids).filter((id) => availableIds.has(id)),
    [selection.ids, availableIds],
  )
  const ordered = useMemo(() => sortTracks(available, sort), [available, sort])
  const rows = useMemo(() => matchesFirst(ordered, trackMatcher(deferredQuery)), [ordered, deferredQuery])
  useEffect(() => () => stopPreview('playlist-picker'), [])
  useEffect(() => {
    viewport?.scrollTo({ top: 0 })
  }, [deferredQuery, sort, viewport])

  return (
    <DialogContent
      className="h-dvh max-w-3xl"
      aria-describedby={undefined}
      onOpenAutoFocus={(event) => {
        const search = searchRef.current
        if (search === null) return
        event.preventDefault()
        search.focus({ preventScroll: true })
      }}
      onKeyDown={(event) => {
        if (!event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.code !== `Key${SEARCH_KEYS[1]}`)
          return
        event.preventDefault()
        event.stopPropagation()
        searchRef.current?.focus()
        searchRef.current?.select()
      }}
    >
      <DialogHeader>
        <DialogTitle>Add songs</DialogTitle>
      </DialogHeader>
      <div className="shrink-0 px-6 pt-5 pb-2">
        <LibrarySearchField
          label="Search"
          ref={searchRef}
          shortcutKeys={SEARCH_KEYS}
          aria-keyshortcuts={`Control+${SEARCH_KEYS[1]}`}
          query={query}
          onQueryChange={setQuery}
          className="w-full"
        />
      </div>
      <ScrollArea viewportRef={setViewport} className="min-h-0 flex-1" aria-busy={library.isPending}>
        <div className="px-6 pt-2 pb-6">
          {library.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">
              Loading your library…
            </p>
          ) : library.isError && library.data === undefined ? (
            <div className="flex items-center justify-between gap-3">
              <p role="alert" className="text-sm text-muted-foreground">
                Couldn’t load your library.
              </p>
              <Button type="button" variant="secondary" size="sm" onClick={() => void library.refetch()}>
                Retry
              </Button>
            </div>
          ) : rows.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              No songs available to add.
            </p>
          ) : (
            <>
              {rows[0]?.match === false && (
                <p role="status" className="sr-only">
                  No songs match your search.
                </p>
              )}
              <SongPickerRows
                rows={rows}
                viewport={viewport}
                sort={sort}
                onSort={(key) => setSort((current) => nextTrackSort(current, key))}
                selected={selection.ids}
                pending={pending}
                onSelect={(id, event) => setSelection((previous) => selectTrack(previous, rows, id, event))}
                onSelectAll={() => setSelection(selectAllTracks(rows))}
              />
            </>
          )}
        </div>
      </ScrollArea>
      <DialogFooter>
        <Button
          type="button"
          variant="ghost"
          disabled={selectedIds.length === 0 || pending}
          onClick={() => setSelection(emptyTrackSelection)}
        >
          Deselect All
        </Button>
        <Button type="button" disabled={selectedIds.length === 0 || pending} onClick={() => onAdd(selectedIds)}>
          {pending ? 'Adding…' : selectedIds.length === 0 ? 'Add songs' : `Add ${plural(selectedIds.length, 'song')}`}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}

function SongPickerRows({
  rows,
  viewport,
  sort,
  onSort,
  selected,
  pending,
  onSelect,
  onSelectAll,
}: {
  rows: ReturnType<typeof matchesFirst<Track>>
  viewport: HTMLDivElement | null
  sort: TrackSort | undefined
  onSort: (key: TrackSortKey) => void
  selected: ReadonlySet<TrackId>
  pending: boolean
  onSelect: (id: TrackId, event: MouseEvent<HTMLDivElement>) => void
  onSelectAll: () => void
}) {
  const [now] = useState(Date.now)
  const { listRef, items, totalSize, scrollMargin } = useListVirtualizer(viewport, rows.length, trackRowHeight)

  return (
    <div role="table" aria-label="Songs from your library" aria-rowcount={rows.length + 1}>
      <div
        role="row"
        aria-rowindex={1}
        className={cn(
          'sticky top-0 z-20 mb-2 grid h-9 items-center gap-3 border-b bg-card px-2 text-sm text-muted-foreground',
          playlistPickerColumns,
        )}
      >
        <span role="columnheader" className="text-center">
          #
        </span>
        {pickerSortColumns.map(({ column, label, align, className }) => (
          <div
            key={column}
            role="columnheader"
            aria-sort={sort?.key === column ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}
            className={cn('flex min-w-0 self-stretch', align === 'end' && 'justify-end', className)}
          >
            <TrackSortHeader
              column={column}
              label={label}
              sort={sort}
              onSort={onSort}
              align={align}
              className="min-w-0 flex-1"
            >
              {column === 'duration' ? <ClockIcon className="size-4" /> : label}
            </TrackSortHeader>
          </div>
        ))}
      </div>
      <div
        ref={listRef}
        role="rowgroup"
        className="relative"
        style={{ height: totalSize }}
        onKeyDown={(event) => {
          if (pending || event.defaultPrevented || event.altKey || event.shiftKey) return
          if ((event.ctrlKey || event.metaKey) && event.code === 'KeyA') {
            event.preventDefault()
            onSelectAll()
          }
        }}
      >
        {items.map(({ index, size, start }) => {
          const row = rows[index]
          if (row === undefined) return null
          const { item: track, match } = row
          return (
            <div
              key={track.id}
              role="presentation"
              className="absolute inset-x-0 top-0"
              style={{ height: size, transform: `translateY(${start - scrollMargin}px)` }}
            >
              <PlaylistSongResultRow
                track={track}
                position={index + 1}
                now={now}
                className={match ? '' : 'opacity-35'}
                disabled={pending}
                onPick={(event) => onSelect(track.id, event)}
                selected={selected.has(track.id)}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}

const pickerSortColumns = [
  { column: 'title', label: 'Title', align: 'start', className: 'pl-[3.25rem]' },
  { column: 'album', label: 'Album', align: 'start', className: '' },
  { column: 'duration', label: 'Duration', align: 'end', className: 'pr-4' },
  { column: 'fileCreatedAt', label: 'Added', align: 'end', className: 'pr-4' },
] as const satisfies readonly {
  column: TrackSortKey
  label: string
  align: 'start' | 'end'
  className: string
}[]
