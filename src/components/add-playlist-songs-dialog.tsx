import { useMutation, useQuery } from '@tanstack/react-query'
import { ListPlusIcon, SearchIcon } from 'lucide-react'
import { useDeferredValue, useMemo, useState } from 'react'
import type { Playlist, Track, TrackId } from '@/bindings'
import { Cover } from '@/components/cover'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { TextField } from '@/components/ui/text-field'
import { credit, plural } from '@/lib/format'
import { mutations, queries } from '@/lib/query'
import { matcher } from '@/lib/search'

type Props = { playlist: Playlist; tracks: Track[] }

export function AddPlaylistSongsDialog({ playlist, tracks }: Props) {
  const [open, setOpen] = useState(false)
  const add = useMutation(mutations.addToPlaylist())

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant={tracks.length === 0 ? 'default' : 'secondary'} disabled={add.isPending}>
          <ListPlusIcon />
          Add songs
        </Button>
      </DialogTrigger>
      {open && (
        <SongPicker
          playlist={playlist}
          tracks={tracks}
          pending={add.isPending}
          onAdd={(trackIds) =>
            add.mutate({ id: playlist.id, name: playlist.name, trackIds }, { onSuccess: () => setOpen(false) })
          }
        />
      )}
    </Dialog>
  )
}

function SongPicker({
  playlist,
  tracks,
  pending,
  onAdd,
}: Props & { pending: boolean; onAdd: (ids: TrackId[]) => void }) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<TrackId[]>([])
  const deferredQuery = useDeferredValue(query)
  const library = useQuery({ ...queries.tracks(), meta: { inline: true } })
  const available = useMemo(() => {
    const existing = new Set(tracks.map((track) => track.id))
    return (library.data ?? []).filter((track) => track.presence === 'present' && !existing.has(track.id))
  }, [library.data, tracks])
  const availableIds = useMemo(() => new Set(available.map((track) => track.id)), [available])
  const selectedIds = selected.filter((id) => availableIds.has(id))
  const selectedSet = new Set(selectedIds)
  const matches = useMemo(() => {
    if (deferredQuery.trim() === '') return available
    const matchesQuery = matcher(deferredQuery)
    return available.filter((track) => matchesQuery(`${track.title} ${credit(track.artists)} ${track.album ?? ''}`))
  }, [available, deferredQuery])

  return (
    <DialogContent className="max-w-lg">
      <DialogHeader>
        <DialogTitle>Add songs</DialogTitle>
        <DialogDescription>Choose songs from your library to add to {playlist.name}.</DialogDescription>
      </DialogHeader>
      <div className="shrink-0 px-6 pt-5 pb-2">
        <TextField
          label="Search"
          icon={SearchIcon}
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onClear={() => setQuery('')}
        />
      </div>
      <DialogBody className="h-72 gap-2 pt-2" aria-busy={library.isPending}>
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
        ) : matches.length === 0 ? (
          <p role="status" className="text-sm text-muted-foreground">
            {available.length === 0 ? 'No songs available to add.' : 'No songs match your search.'}
          </p>
        ) : (
          <ul className="flex flex-col gap-1" aria-label="Songs from your library">
            {matches.map((track) => (
              <li key={track.id}>
                <label className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 focus-within:bg-surface-hover hover:bg-surface-hover">
                  <Checkbox
                    checked={selectedSet.has(track.id)}
                    disabled={pending}
                    onCheckedChange={(checked) =>
                      setSelected((ids) =>
                        checked === true ? [...ids, track.id] : ids.filter((id) => id !== track.id),
                      )
                    }
                  />
                  <Cover src={track.cover} kind="track" className="size-9" />
                  <span className="min-w-0 text-sm">
                    <span className="block truncate font-medium">{track.title}</span>
                    <span className="block truncate text-muted-foreground">
                      {[credit(track.artists), track.album].filter(Boolean).join(' • ')}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="ghost">
            Cancel
          </Button>
        </DialogClose>
        <Button type="button" disabled={selectedIds.length === 0 || pending} onClick={() => onAdd(selectedIds)}>
          {pending ? 'Adding…' : selectedIds.length === 0 ? 'Add songs' : `Add ${plural(selectedIds.length, 'song')}`}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
