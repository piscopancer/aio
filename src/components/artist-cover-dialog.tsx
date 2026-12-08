import { useMutation } from '@tanstack/react-query'
import { PencilIcon } from 'lucide-react'
import { useState } from 'react'
import type { Album, AlbumId, Artist, Track } from '@/bindings'
import { AlbumCover, Cover } from '@/components/cover'
import { CoverPicker } from '@/components/cover-picker'
import { Marquee } from '@/components/marquee'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { mutations } from '@/lib/query'
import { cn } from '@/lib/utils'

type ArtistCoverProps = {
  artist: Artist
  albums: readonly Album[]
  tracks: readonly Track[]
}

export function ArtistCoverDialog({ artist, albums, tracks }: ArtistCoverProps) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label="Edit artist image"
          className="group relative block size-full cursor-pointer overflow-hidden rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <Cover src={artist.cover} kind="artist" className="size-full" />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 grid place-items-center bg-black/70 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
          >
            <PencilIcon className="size-7" />
          </span>
        </button>
      </DialogTrigger>
      {open && <ArtistCoverForm artist={artist} albums={albums} tracks={tracks} onDone={() => setOpen(false)} />}
    </Dialog>
  )
}

function ArtistCoverForm({ artist, albums, tracks, onDone }: ArtistCoverProps & { onDone: () => void }) {
  const [cover, setCover] = useState(artist.cover)
  const save = useMutation(mutations.setArtistCover())
  const suggestions = new Map<string, { title: string; albumId: AlbumId | null }>()
  for (const album of albums) {
    if (album.cover !== null) suggestions.set(album.cover, { title: album.title, albumId: album.id })
  }
  for (const track of tracks) {
    if (track.albumId === null && track.cover !== null && !suggestions.has(track.cover)) {
      suggestions.set(track.cover, { title: track.title, albumId: null })
    }
  }

  return (
    <DialogContent aria-describedby={undefined} className="max-w-lg">
      <DialogHeader>
        <DialogTitle>Artist image</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <CoverPicker
          animated
          label="Upload image"
          removable={cover !== null}
          onPick={setCover}
          onRemove={() => setCover(null)}
          className="size-32 self-center"
        >
          <Cover src={cover} kind="artist" className="size-full" />
        </CoverPicker>
        {suggestions.size > 0 && (
          <ul aria-label="Album and track covers" className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {Array.from(suggestions, ([path, { title, albumId }]) => (
              <li key={path} className="min-w-0">
                <button
                  type="button"
                  aria-pressed={cover === path}
                  onClick={() => setCover(path)}
                  className={cn(
                    'group flex w-full cursor-pointer flex-col gap-1 rounded-md p-1.5 text-left text-xs hover:bg-surface-hover',
                    cover === path && 'bg-secondary ring-1 ring-primary',
                  )}
                >
                  {albumId === null ? (
                    <Cover src={path} kind="track" className="w-full" />
                  ) : (
                    <AlbumCover src={path} albumId={albumId} className="w-full" />
                  )}
                  <Marquee className="w-full">{title}</Marquee>
                </button>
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
        <Button
          type="button"
          variant="light"
          disabled={save.isPending || cover === artist.cover}
          onClick={() => save.mutate({ id: artist.id, cover }, { onSuccess: onDone })}
        >
          Save
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
