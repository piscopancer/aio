import { useMutation } from '@tanstack/react-query'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { TypeIcon } from 'lucide-react'
import { useState } from 'react'
import type { Album, AlbumId, CoverChange } from '@/bindings'
import {
  ALBUM_TITLE_HINT,
  AlbumArtistsField,
  AlbumEditCoverPicker,
  AlbumEditSection,
  AlbumYearField,
  ReleaseTypeField,
  albumYearValid,
} from '@/components/album-edit-section'
import { AlbumCover } from '@/components/cover'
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
import { TextField } from '@/components/ui/text-field'
import { invalidateLibrary, mutations, queries, queryClient } from '@/lib/query'

export function AlbumEditDialog({ album, onClose }: { album: Album; onClose: () => void }) {
  const [title, setTitle] = useState(album.title)
  const [artists, setArtists] = useState(() => album.artists.map(({ name }) => name))
  const [year, setYear] = useState(album.year?.toString() ?? '')
  const [releaseType, setReleaseType] = useState(album.releaseType)
  const [cover, setCover] = useState<CoverChange>({ kind: 'keep' })
  const [importing, setImporting] = useState(false)
  const [target, setTarget] = useState<Album | null>(null)
  const navigate = useNavigate()
  const router = useRouter()
  const save = useMutation({
    ...mutations.editAlbum(),
    onSuccess: async (outcome) => {
      if (outcome.kind === 'needsMerge') {
        setTarget(outcome.album)
        return
      }

      onClose()
      try {
        if (outcome.id !== album.id) {
          const onSourcePage = router.state.matches.some(
            (match) => match.routeId === '/albums/$albumId' && match.params.albumId === album.id,
          )
          if (onSourcePage) {
            await navigate({ to: '/albums/$albumId', params: { albumId: outcome.id }, replace: true })
          }
          queryClient.removeQueries(queries.album(album.id))
        }
      } finally {
        await invalidateLibrary()
      }
    },
  })
  const coverPath = cover.kind === 'keep' ? album.cover : cover.kind === 'set' ? cover.path : null
  const blocked = title.trim() === '' || !albumYearValid(year) || (album.artists.length > 0 && artists.length === 0)
  const submit = (mergeInto: AlbumId | null) => {
    if (save.isPending || importing || blocked) return
    save.mutate({
      id: album.id,
      edit: { title, artists, year: year === '' ? null : Number(year), releaseType, cover, mergeInto },
    })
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
              <fieldset disabled={save.isPending} className="min-w-0">
                <AlbumEditSection
                  card={false}
                  artwork={
                    <fieldset disabled={importing} className="contents">
                      <AlbumEditCoverPicker
                        src={coverPath}
                        albumId={album.id}
                        onPick={(path) => setCover({ kind: 'set', path })}
                        onRemove={() => setCover({ kind: 'remove' })}
                        onImportingChange={setImporting}
                      />
                    </fieldset>
                  }
                >
                  <TextField
                    label="Title"
                    icon={TypeIcon}
                    hint={ALBUM_TITLE_HINT}
                    art={title.trim() === '' ? undefined : <AlbumCover src={coverPath} albumId={album.id} />}
                    autoFocus
                    disabled={save.isPending}
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    onClear={() => setTitle('')}
                    onFocus={(event) => event.target.select()}
                    className="col-span-2 min-w-0"
                  />
                  <AlbumArtistsField value={artists} onValueChange={setArtists} />
                  <AlbumYearField value={year} onValueChange={setYear} disabled={save.isPending} />
                  <ReleaseTypeField value={releaseType} onValueChange={setReleaseType} disabled={save.isPending} />
                </AlbumEditSection>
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
          title="Merge albums?"
          source={{ title: album.title, artwork: <AlbumCover src={coverPath} albumId={album.id} /> }}
          target={{
            title: target.title,
            artwork: <AlbumCover src={target.cover} albumId={target.id} className="justify-self-end" />,
          }}
          pending={save.isPending}
          onMerge={() => submit(target.id)}
        />
      )}
    </Dialog>
  )
}
