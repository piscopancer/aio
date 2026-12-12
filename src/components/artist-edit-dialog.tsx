import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import type { Album, AlbumId, Artist, ArtistId, Track } from '@/bindings'
import { AlbumCover, Cover } from '@/components/cover'
import { CoverPicker, CoverSuggestions, shownCover, useCoverChange } from '@/components/cover-picker'
import { DetailsNameField, EditDetailsDialogContent } from '@/components/edit-details-dialog-content'
import { Hint } from '@/components/hint'
import { MergeDialogContent, useMergeTarget } from '@/components/merge-dialog-content'
import { Dialog } from '@/components/ui/dialog'
import { useCompleteLibraryEdit } from '@/lib/library-detail'
import { mutations } from '@/lib/query'
import { cn } from '@/lib/utils'

type ArtistEditProps = {
  artist: Artist
  albums: readonly Album[]
  tracks: readonly Track[]
}

export function ArtistEditDialog({ artist, albums, tracks, onClose }: ArtistEditProps & { onClose: () => void }) {
  const [name, setName] = useState(artist.name)
  const { cover, pickCover, removeCover } = useCoverChange()
  const [importing, setImporting] = useState(false)
  const { target, setTarget, changeOpen } = useMergeTarget<Artist>(onClose)
  const completeEdit = useCompleteLibraryEdit(onClose)
  const save = useMutation({
    ...mutations.editArtist(),
    onSuccess: (outcome) => {
      if (outcome.kind === 'needsMerge') {
        setTarget(outcome.artist)
        return
      }

      return completeEdit({ kind: 'artist', previousId: artist.id, id: outcome.id })
    },
  })
  const coverPath = shownCover(cover, artist.cover)
  const blocked = name.trim() === '' || (name.trim() === artist.name && cover.kind === 'keep')
  const submit = (mergeInto: ArtistId | null) => {
    if (save.isPending || importing || blocked) return
    save.mutate({ id: artist.id, edit: { name, cover, mergeInto } })
  }

  return (
    <Dialog open onOpenChange={(open) => changeOpen(open, save.isPending)}>
      {target === null ? (
        <EditDetailsDialogContent
          key="edit"
          pending={save.isPending}
          saveDisabled={blocked || importing}
          onSave={() => submit(null)}
        >
          <fieldset disabled={save.isPending} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-3">
            <CoverPicker
              animated
              removable={coverPath !== null}
              onPick={pickCover}
              onRemove={removeCover}
              onImportingChange={setImporting}
              className="size-32"
            >
              <Cover src={coverPath} kind="artist" className="size-full" />
            </CoverPicker>
            <DetailsNameField label="Name" value={name} onValueChange={setName} />
            <ArtistCoverSuggestions albums={albums} tracks={tracks} cover={coverPath} onChange={pickCover} />
          </fieldset>
        </EditDetailsDialogContent>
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
    <CoverSuggestions className="col-start-1" listLabel="Album and track covers">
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
    </CoverSuggestions>
  )
}
