import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import type { Album, AlbumId } from '@/bindings'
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
import { shownCover, useCoverChange } from '@/components/cover-picker'
import { DetailsNameField, EditDetailsDialogContent } from '@/components/edit-details-dialog-content'
import { MergeDialogContent, useMergeTarget } from '@/components/merge-dialog-content'
import { Dialog } from '@/components/ui/dialog'
import { useCompleteLibraryEdit } from '@/lib/library-detail'
import { mutations } from '@/lib/query'

export function AlbumEditDialog({ album, onClose }: { album: Album; onClose: () => void }) {
  const [title, setTitle] = useState(album.title)
  const [artists, setArtists] = useState(() => album.artists.map(({ name }) => name))
  const [year, setYear] = useState(album.year?.toString() ?? '')
  const [releaseType, setReleaseType] = useState(album.releaseType)
  const { cover, pickCover, removeCover } = useCoverChange()
  const [importing, setImporting] = useState(false)
  const { target, setTarget, changeOpen } = useMergeTarget<Album>(onClose)
  const completeEdit = useCompleteLibraryEdit(onClose)
  const save = useMutation({
    ...mutations.editAlbum(),
    onSuccess: (outcome) => {
      if (outcome.kind === 'needsMerge') {
        setTarget(outcome.album)
        return
      }

      return completeEdit({ kind: 'album', previousId: album.id, id: outcome.id })
    },
  })
  const coverPath = shownCover(cover, album.cover)
  const blocked = title.trim() === '' || !albumYearValid(year) || (album.artists.length > 0 && artists.length === 0)
  const submit = (mergeInto: AlbumId | null) => {
    if (save.isPending || importing || blocked) return
    save.mutate({
      id: album.id,
      edit: { title, artists, year: year === '' ? null : Number(year), releaseType, cover, mergeInto },
    })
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
          <fieldset disabled={save.isPending} className="min-w-0">
            <AlbumEditSection
              card={false}
              artwork={
                <fieldset disabled={importing} className="contents">
                  <AlbumEditCoverPicker
                    src={coverPath}
                    albumId={album.id}
                    onPick={pickCover}
                    onRemove={removeCover}
                    onImportingChange={setImporting}
                  />
                </fieldset>
              }
            >
              <DetailsNameField
                label="Title"
                hint={ALBUM_TITLE_HINT}
                art={title.trim() === '' ? undefined : <AlbumCover src={coverPath} albumId={album.id} />}
                disabled={save.isPending}
                value={title}
                onValueChange={setTitle}
                className="col-span-2 min-w-0"
              />
              <AlbumArtistsField value={artists} onValueChange={setArtists} />
              <AlbumYearField value={year} onValueChange={setYear} disabled={save.isPending} />
              <ReleaseTypeField value={releaseType} onValueChange={setReleaseType} disabled={save.isPending} />
            </AlbumEditSection>
          </fieldset>
        </EditDetailsDialogContent>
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
