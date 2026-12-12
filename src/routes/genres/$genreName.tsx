import { useMutation, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { AddGenreSongsDialog } from '@/components/add-songs-dialog'
import { GenreArtwork } from '@/components/genre-artwork'
import { MetaStat, MetaStats, PageHeader } from '@/components/page-header'
import { PlayButton } from '@/components/play-button'
import { TrackSearchActions, useTrackSearch } from '@/components/track-search-field'
import { TrackTable } from '@/components/track-table'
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
import { Input } from '@/components/ui/input'
import { totalDuration } from '@/lib/format'
import { mutations, queries } from '@/lib/query'

export const Route = createFileRoute('/genres/$genreName')({
  loader: ({ context, params }) =>
    Promise.all([
      context.queryClient.ensureQueryData(queries.genres()),
      context.queryClient.ensureQueryData(queries.genreTracks(params.genreName)),
    ]),
  component: GenrePage,
})

function GenrePage() {
  const { genreName } = Route.useParams()
  const { data: genre } = useSuspenseQuery({
    ...queries.genres(),
    select: (genres) => genres.find(({ name }) => name === genreName),
  })
  const { data: tracks } = useSuspenseQuery(queries.genreTracks(genreName))
  const context = { kind: 'genre', name: genreName } as const
  const [query, setQuery] = useTrackSearch(context)
  const [renaming, setRenaming] = useState(false)
  const covers = genre?.covers ?? []

  return (
    <>
      <PageHeader
        dragCollection={tracks.length > 0 ? context : undefined}
        eyebrow="Genre"
        title={genreName}
        art={covers[0] ?? null}
        cover={<GenreArtwork covers={covers} />}
        onTitleClick={tracks.length > 0 ? () => setRenaming(true) : undefined}
        meta={
          <MetaStats>
            <MetaStat kind="songs" value={tracks.length} />
            {tracks.length > 0 && <MetaStat kind="length" value={totalDuration(tracks)} />}
          </MetaStats>
        }
      >
        <PlayButton context={context} disabled={tracks.length === 0} />
        <TrackSearchActions query={query} onQueryChange={setQuery}>
          <AddGenreSongsDialog key={genreName} name={genreName} tracks={tracks} />
        </TrackSearchActions>
      </PageHeader>
      {tracks.length > 0 ? (
        <TrackTable tracks={tracks} context={context} query={query} />
      ) : (
        <p className="px-6 py-6 text-muted-foreground">No songs in this genre.</p>
      )}
      {renaming && <RenameGenreDialog key={genreName} name={genreName} onClose={() => setRenaming(false)} />}
    </>
  )
}

function RenameGenreDialog({ name, onClose }: { name: string; onClose: () => void }) {
  const [value, setValue] = useState(name)
  const inputRef = useRef<HTMLInputElement>(null)
  const newName = value.trim()
  const rename = useMutation(mutations.renameGenre())
  const navigate = Route.useNavigate()
  const canSubmit = newName !== '' && newName !== name && !rename.isPending

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !rename.isPending) onClose()
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          const input = inputRef.current
          if (input === null) return
          event.preventDefault()
          input.focus()
          input.select()
        }}
      >
        <DialogHeader>
          <DialogTitle>Rename genre</DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault()
            if (!canSubmit) return
            rename.mutate(
              { name, newName },
              {
                onSuccess: () => {
                  onClose()
                  void navigate({ to: '/genres/$genreName', params: { genreName: newName }, replace: true })
                },
              },
            )
          }}
        >
          <DialogBody>
            <Input
              ref={inputRef}
              aria-label="Genre name"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              disabled={rename.isPending}
            />
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost" disabled={rename.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={!canSubmit}>
              {rename.isPending ? 'Renaming…' : 'Rename'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
