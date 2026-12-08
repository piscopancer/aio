import { useMutation } from '@tanstack/react-query'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { ArrowRightIcon, TypeIcon } from 'lucide-react'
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
import { Marquee } from '@/components/marquee'
import { pageHeaderCoverSize } from '@/components/page-header'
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

const titleCapsuleClass = 'grid min-w-0 items-center rounded-full px-3'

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
        <DialogContent key="merge" aria-describedby={undefined} className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Merge albums?</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div className="grid w-full max-w-92 gap-y-3 self-center">
              <div
                className="grid max-w-full grid-cols-2 justify-self-center *:w-[120%] *:shadow-lg"
                style={{ width: `calc(${pageHeaderCoverSize} / 0.6)` }}
              >
                <AlbumCover src={coverPath} albumId={album.id} />
                <AlbumCover src={target.cover} albumId={target.id} className="justify-self-end" />
              </div>
              <div className="grid h-10 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] text-center font-semibold">
                <div className={`${titleCapsuleClass} bg-secondary`}>
                  <Marquee className="text-muted-foreground">{album.title}</Marquee>
                </div>
                <div className="grid w-10 place-items-center">
                  <ArrowRightIcon aria-hidden="true" className="size-5 text-muted-foreground" />
                </div>
                <div className={`${titleCapsuleClass} bg-accent`}>
                  <Marquee>{target.title}</Marquee>
                </div>
              </div>
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost" disabled={save.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button variant="light" disabled={save.isPending} onClick={() => submit(target.id)}>
              Merge
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}
