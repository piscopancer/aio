import { useMutation } from '@tanstack/react-query'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { TypeIcon } from 'lucide-react'
import { useState } from 'react'
import type { Album, AlbumId, Artist, ArtistId, CoverChange, Track } from '@/bindings'
import { AlbumCover, Cover } from '@/components/cover'
import { CoverPicker } from '@/components/cover-picker'
import { Hint } from '@/components/hint'
import { MergeDialogContent } from '@/components/merge-dialog-content'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { FadedScrollArea } from '@/components/ui/faded-scroll-area'
import { TextField } from '@/components/ui/text-field'
import { invalidateLibrary, mutations, queries, queryClient } from '@/lib/query'
import { cn } from '@/lib/utils'

type ArtistEditProps = {
  artist: Artist
  albums: readonly Album[]
  tracks: readonly Track[]
}

export function ArtistEditDialog({ artist, albums, tracks, onClose }: ArtistEditProps & { onClose: () => void }) {
  const [name, setName] = useState(artist.name)
  const [cover, setCover] = useState<CoverChange>({ kind: 'keep' })
  const [importing, setImporting] = useState(false)
  const [target, setTarget] = useState<Artist | null>(null)
  const navigate = useNavigate()
  const router = useRouter()
  const save = useMutation({
    ...mutations.editArtist(),
    onSuccess: async (outcome) => {
      if (outcome.kind === 'needsMerge') {
        setTarget(outcome.artist)
        return
      }

      onClose()
      try {
        if (outcome.id !== artist.id) {
          const onSourcePage = router.state.matches.some(
            (match) => match.routeId === '/artists/$artistId' && match.params.artistId === artist.id,
          )
          if (onSourcePage) {
            await navigate({ to: '/artists/$artistId', params: { artistId: outcome.id }, replace: true })
          }
          queryClient.removeQueries(queries.artist(artist.id))
        }
      } finally {
        await invalidateLibrary()
      }
    },
  })
  const coverPath = cover.kind === 'keep' ? artist.cover : cover.kind === 'set' ? cover.path : null
  const changeCover = (path: Artist['cover']) => setCover(path === null ? { kind: 'remove' } : { kind: 'set', path })
  const blocked = name.trim() === '' || (name.trim() === artist.name && cover.kind === 'keep')
  const submit = (mergeInto: ArtistId | null) => {
    if (save.isPending || importing || blocked) return
    save.mutate({ id: artist.id, edit: { name, cover, mergeInto } })
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open || save.isPending) return
        if (target === null) onClose()
        else setTarget(null)
      }}
    >
      {target === null ? (
        <DialogContent key="edit" aria-describedby={undefined} className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit details</DialogTitle>
          </DialogHeader>
          <form
            className="flex min-h-0 flex-col"
            onSubmit={(event) => {
              event.preventDefault()
              submit(null)
            }}
          >
            <DialogBody>
              <fieldset disabled={save.isPending} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-3">
                <CoverPicker
                  animated
                  removable={coverPath !== null}
                  onPick={changeCover}
                  onRemove={() => changeCover(null)}
                  onImportingChange={setImporting}
                  className="size-32"
                >
                  <Cover src={coverPath} kind="artist" className="size-full" />
                </CoverPicker>
                <TextField
                  label="Name"
                  icon={TypeIcon}
                  autoFocus
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  onClear={() => setName('')}
                  onFocus={(event) => event.target.select()}
                />
                <ArtistCoverSuggestions albums={albums} tracks={tracks} cover={coverPath} onChange={changeCover} />
              </fieldset>
            </DialogBody>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost" disabled={save.isPending}>
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" variant="light" disabled={blocked || importing || save.isPending}>
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      ) : (
        <MergeDialogContent
          key="merge"
          title="Merge artists?"
          source={{ title: artist.name, artwork: <Cover src={coverPath} kind="artist" /> }}
          target={{
            title: target.name,
            artwork: <Cover src={target.cover} kind="artist" className="justify-self-end" />,
          }}
          pending={save.isPending}
          onMerge={() => submit(target.id)}
        />
      )}
    </Dialog>
  )
}

function ArtistCoverSuggestions({
  albums,
  tracks,
  cover,
  onChange,
}: Pick<ArtistEditProps, 'albums' | 'tracks'> & {
  cover: Artist['cover']
  onChange: (cover: NonNullable<Artist['cover']>) => void
}) {
  const suggestions = new Map<string, { title: string; albumId: AlbumId | null }>()
  for (const album of albums) {
    if (album.cover !== null) suggestions.set(album.cover, { title: album.title, albumId: album.id })
  }
  for (const track of tracks) {
    if (track.albumId === null && track.cover !== null && !suggestions.has(track.cover)) {
      suggestions.set(track.cover, { title: track.title, albumId: null })
    }
  }

  if (suggestions.size === 0) return null

  return (
    <FadedScrollArea
      className="@container col-start-1 m-[calc(-1*var(--cover-inset))] [--cover-gap:--spacing(2)] [--cover-inset:--spacing(0.5)]"
      viewportClassName="[--cover-row:calc((100cqw-var(--cover-gap)-2*var(--cover-inset))/2)] max-h-[calc(2.5*var(--cover-row)+2*var(--cover-gap)+2*var(--cover-inset))]"
    >
      <ul aria-label="Album and track covers" className="grid grid-cols-2 gap-(--cover-gap) p-(--cover-inset)">
        {Array.from(suggestions, ([path, { title, albumId }]) => (
          <li key={path} className="min-w-0">
            <Hint label={title}>
              <button
                type="button"
                aria-label={title}
                aria-pressed={cover === path}
                onClick={() => onChange(path)}
                className={cn(
                  'block w-full cursor-pointer hover:bg-surface-hover',
                  albumId === null ? 'rounded-md' : 'rounded-full',
                  cover === path && 'bg-secondary ring-1 ring-primary',
                )}
              >
                {albumId === null ? (
                  <Cover src={path} kind="track" className="w-full" />
                ) : (
                  <AlbumCover src={path} albumId={albumId} className="w-full" />
                )}
              </button>
            </Hint>
          </li>
        ))}
      </ul>
    </FadedScrollArea>
  )
}
