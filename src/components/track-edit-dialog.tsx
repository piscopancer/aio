import { useMutation, useQuery } from '@tanstack/react-query'
import {
  CircleAlertIcon,
  DiscIcon,
  HashIcon,
  LoaderCircleIcon,
  MessageSquareTextIcon,
  ScrollTextIcon,
  PenLineIcon,
  PianoIcon,
  TypeIcon,
} from 'lucide-react'
import { type ReactNode, useState } from 'react'
import {
  type Album,
  TRACK_NUMBER_MAX,
  type TagMatch,
  type Track,
  type TrackTags,
} from '@/bindings'
import {
  ALBUM_TITLE_HINT,
  AlbumArtistsField,
  AlbumEditCoverPicker,
  AlbumEditSection,
  AlbumYearField,
  ReleaseTypeField,
  albumYearValid,
} from '@/components/album-edit-section'
import { shownCover, useCoverChange } from '@/components/cover-picker'
import { VersionTabs, duplicateLyrics, useVersionDraft } from '@/components/lyric-versions'
import { LrcField } from '@/components/lrc-field'
import { CoverVariants, FoundPanel, Variants, variantsOf } from '@/components/found-tags'
import {
  AlbumField,
  ArtistsField,
  GenresField,
  findAlbum,
  leading,
  ownAlbumArtists,
  ownedBy,
  sameNames,
} from '@/components/library-fields'
import { SongCard } from '@/components/song-card'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogSaveButton,
} from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { TextAreaField } from '@/components/ui/text-area-field'
import { NumericTextField, TextField } from '@/components/ui/text-field'
import { mutations, queries } from '@/lib/query'
import { closeTrackEditor, useTrackEditor } from '@/lib/track-editor'
import { cn } from '@/lib/utils'

/** Dialog that edits the tags of the song `editTrack` was last given; mounted once in the shell. */
export function TrackEditDialog() {
  const track = useTrackEditor((state) => state.track)
  return (
    <Dialog open={track !== null} onOpenChange={(open) => !open && closeTrackEditor()}>
      {track !== null && (
        <DialogContent expandable className="group/tags max-w-5xl has-data-found:max-w-7xl" aria-describedby={undefined}>
          <DialogHeader heading="Edit details" />
          <TagsLoader key={track.id} track={track} />
        </DialogContent>
      )}
    </Dialog>
  )
}

function TagsLoader({ track }: { track: Track }) {
  const tags = useQuery(queries.trackTags(track.id))
  if (tags.data !== undefined) return <TagsForm track={track} tags={tags.data} />
  return (
    <DialogBody>
      <p className="flex items-center gap-2 text-sm text-muted-foreground [&_svg]:size-4">
        {tags.error === null ? (
          <LoaderCircleIcon className="animate-spin" />
        ) : (
          <CircleAlertIcon className="text-destructive" />
        )}
        {tags.error?.message ?? 'Reading the file…'}
      </p>
    </DialogBody>
  )
}

/** A track or disc number as typed: empty, or a number in range. */
const numberValid = (text: string) => text === '' || (Number(text) >= 1 && Number(text) <= TRACK_NUMBER_MAX)

const numberOrNull = (text: string) => (text === '' ? null : Number(text))

/** Whether `names` already holds `name`, whatever its case. */
const holds = (names: readonly string[], name: string) =>
  names.some((known) => known.toLowerCase() === name.toLowerCase())

/** The finds before any search, one array for good, so the fields fed from them hold still while the user types. */
const NO_MATCHES: readonly TagMatch[] = []

function TagsForm({ track, tags }: { track: Track; tags: TrackTags }) {
  const openTranscription = useTrackEditor((state) => state.openTranscription)
  const [title, setTitle] = useState(tags.title)
  const [artists, setArtists] = useState(tags.artists)
  // a file without album artists belongs to its main artist, so the field shows who that is
  const [albumArtists, setAlbumArtists] = useState(
    tags.albumArtists.length > 0 ? tags.albumArtists : tags.artists.slice(0, 1),
  )
  const [album, setAlbum] = useState(tags.album ?? '')
  const [keepSourceAlbum, setKeepSourceAlbum] = useState(false)
  const [year, setYear] = useState(tags.year?.toString() ?? '')
  const [releaseType, setReleaseType] = useState(tags.releaseType)
  const [trackNo, setTrackNo] = useState(tags.trackNo?.toString() ?? '')
  const [discNo, setDiscNo] = useState(tags.discNo?.toString() ?? '')
  const [genres, setGenres] = useState(tags.genres)
  const [composers, setComposers] = useState(tags.composers)
  const [lyricists, setLyricists] = useState(tags.lyricists)
  const [comment, setComment] = useState(tags.comment ?? '')
  const draft = useVersionDraft(tags.id3Lyrics ? tags.lyrics : tags.lyrics.slice(0, 1))
  const { cover, pickCover, removeCover, resetCover } = useCoverChange()
  const save = useMutation(mutations.editTrack())
  const search = useMutation(mutations.searchTags())
  const [searchHeight, setSearchHeight] = useState<number>()
  const [popoverBoundary, setPopoverBoundary] = useState<HTMLDivElement | null>(null)
  const matches = search.data?.matches ?? NO_MATCHES
  const searched = search.data !== undefined || search.isPending
  /** Adds a found name after the ones a list field already holds. */
  const addTo = (names: readonly string[], setNames: (names: string[]) => void) => (name: string) =>
    !holds(names, name) && setNames([...names, name])
  const addGenre = addTo(genres, setGenres)
  /** Takes every tag a find knows; the ones it does not know stay as they are. */
  const apply = (match: TagMatch) => {
    setTitle(match.title)
    if (match.artists.length > 0) setArtists(match.artists)
    if (match.composers.length > 0) setComposers(match.composers)
    if (match.lyricists.length > 0) setLyricists(match.lyricists)
    if (match.album !== null) setAlbum(match.album)
    if (match.year !== null) setYear(match.year.toString())
    if (match.trackNo !== null) setTrackNo(match.trackNo.toString())
    if (match.discNo !== null) setDiscNo(match.discNo.toString())
    if (match.genre !== null) addGenre(match.genre)
  }
  /** The found values of a field other than the one it holds. */
  const found = (field: (match: TagMatch) => string | number | null, current: string) =>
    variantsOf(
      matches.map((match) => field(match)?.toString() ?? null),
      current,
    )
  /** The names a list field could take from the finds, one by one, leaving out those it already holds. */
  const foundNames = (field: (match: TagMatch) => readonly string[], names: readonly string[]) =>
    variantsOf(
      matches.flatMap(field).filter((name) => !holds(names, name)),
      '',
    )

  const { main, ownOwners, owners, joined, own } = useAlbumPlacement(
    track,
    tags,
    album,
    artists,
    albumArtists,
    keepSourceAlbum,
  )
  const albumYear = (joined === null ? tags.year : joined.year)?.toString() ?? ''
  const albumType = joined === null ? tags.releaseType : joined.releaseType
  const [previousJoined, setPreviousJoined] = useState<Album | null>(null)
  // Start with the destination's details when it changes. Leaving it for a new album keeps the draft.
  if (joined?.id !== previousJoined?.id) {
    setPreviousJoined(joined)
    if (joined !== null || own !== null) {
      setYear(albumYear)
      setReleaseType(albumType)
      resetCover()
    } else if (previousJoined !== null && cover.kind === 'keep') {
      pickCover(previousJoined.cover)
    }
  }
  const destination = joined ?? own

  const yearValid = albumYearValid(year)
  const blocked = duplicateLyrics(draft.versions) || !yearValid || !numberValid(trackNo) || !numberValid(discNo)
  const coverNow = shownCover(cover, joined === null ? track.cover : joined.cover)
  const { data: writers } = useQuery(queries.artistWriters(artists[0]?.trim(), track.id))
  const contributors = [
    { key: 'composers', label: 'Composers', icon: PianoIcon, value: composers, change: setComposers },
    { key: 'lyricists', label: 'Lyricists', icon: PenLineIcon, value: lyricists, change: setLyricists },
  ] as const
  const positions = [
    { key: 'discNo', label: 'Disc', icon: DiscIcon, hint: HINTS.disc, value: discNo, change: setDiscNo },
    { key: 'trackNo', label: 'Track', icon: HashIcon, hint: HINTS.track, value: trackNo, change: setTrackNo },
  ] as const

  return (
    <DialogForm
      className="group-data-expanded/tags:flex-1"
      onSubmit={() => {
        if (blocked) return
        save.mutate(
          {
            id: track.id,
            edit: {
              title,
              artists,
              albumArtists: [...ownOwners],
              album: album.trim() === '' ? null : album,
              keepSourceAlbum,
              year: numberOrNull(year),
              releaseType,
              trackNo: numberOrNull(trackNo),
              discNo: numberOrNull(discNo),
              genres,
              composers,
              lyricists,
              comment: comment.trim() === '' ? null : comment,
              lyrics: draft.versions.map(({ language, description, text }) => ({ language, description, text })),
              cover,
            },
          },
          { onSuccess: closeTrackEditor },
        )
      }}
    >
      <div
        ref={setPopoverBoundary}
        className={cn('flex min-h-0 group-data-expanded/tags:flex-1', searchHeight === undefined && 'flex-1')}
        style={{ height: searchHeight }}
      >
        <ScrollArea className="min-h-0 min-w-0 flex-1">
          <DialogBody className="overflow-visible">
            <SongCard>
              {/* the song and its album side by side while the card is wide enough for both, one above the other once it is not */}
              <div className="@container min-w-0 flex-1">
                <div className="flex flex-col gap-4 @min-[52rem]:flex-row @min-[52rem]:items-start">
                  <div className="grid min-w-0 flex-1 grid-cols-2 content-start gap-3">
                    <Field className="col-span-2" variants={found((match) => match.title, title)} onPick={setTitle}>
                      <TextField
                        label="Title"
                        icon={TypeIcon}
                        hint={HINTS.title}
                        placeholder={tags.title}
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        onClear={() => setTitle('')}
                      />
                    </Field>
                    <Field
                      className="col-span-2"
                      variants={foundNames((match) => match.artists, artists)}
                      onPick={addTo(artists, setArtists)}
                    >
                      <ArtistsField
                        hint={HINTS.artists}
                        placeholder={tags.artists.join(', ')}
                        value={artists}
                        onValueChange={setArtists}
                      />
                    </Field>
                    <Field
                      className="col-span-2"
                      variants={foundNames((match) => (match.genre === null ? [] : [match.genre]), genres)}
                      onPick={addGenre}
                    >
                      <GenresField
                        hint={HINTS.genres}
                        value={genres}
                        onValueChange={setGenres}
                        artist={artists[0]}
                        trackId={track.id}
                      />
                    </Field>
                    <div className="col-span-2 grid grid-cols-2 gap-3">
                      {contributors.map(({ key, label, icon, value, change }) => (
                        <Field key={key} variants={foundNames((match) => match[key], value)} onPick={addTo(value, change)}>
                          <ArtistsField
                            label={label}
                            icon={icon}
                            hint={HINTS[key]}
                            value={value}
                            onValueChange={change}
                            ranked={writers?.[key]}
                          />
                        </Field>
                      ))}
                    </div>
                    <LrcField
                      className="col-span-2 min-w-0 rounded-lg border p-3"
                      versionDraft={tags.id3Lyrics ? draft : undefined}
                      track={track}
                      popoverBoundary={popoverBoundary}
                      openTranscription={openTranscription}
                      label="Lyrics"
                      icon={ScrollTextIcon}
                      hint={HINTS.lyrics}
                      value={draft.active.text}
                      onChange={(text) => draft.update({ ...draft.active, text })}
                    >
                      {tags.id3Lyrics && <VersionTabs draft={draft} artist={artists[0] ?? ''} id={track.id} />}
                    </LrcField>
                    <TextAreaField
                      label="Comment"
                      icon={MessageSquareTextIcon}
                      hint={HINTS.comment}
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                      className="col-span-2"
                    />
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-4">
                    <AlbumEditSection
                      artwork={
                        <div className="flex w-36 shrink-0 flex-col gap-2">
                          <AlbumEditCoverPicker
                            key={destination?.id}
                            src={coverNow}
                            albumId={destination?.id ?? null}
                            onPick={pickCover}
                            onRemove={removeCover}
                          />
                          <CoverVariants matches={matches} onPick={pickCover} />
                        </div>
                      }
                    >
                      <Field className="col-span-2" variants={found((match) => match.album, album)} onPick={setAlbum}>
                        <AlbumField
                          label="Title"
                          icon={TypeIcon}
                          hint={ALBUM_TITLE_HINT}
                          placeholder={tags.album ?? undefined}
                          value={album}
                          onValueChange={setAlbum}
                          owners={owners}
                          onPick={(picked) => {
                            setKeepSourceAlbum(true)
                            const names = picked.artists.map((artist) => artist.name)
                            setAlbumArtists(names)
                            // a song filed under its main artist follows the picked album's one artist as its lead
                            if (ownOwners.length === 0 && names.length <= 1)
                              setArtists(leading(names[0] ?? null, artists))
                          }}
                        />
                      </Field>
                      <AlbumArtistsField
                        placeholder={main ?? undefined}
                        value={albumArtists}
                        onValueChange={setAlbumArtists}
                      />
                      <Field variants={found((match) => match.year, year)} onPick={setYear}>
                        <AlbumYearField
                          placeholder={albumYear}
                          value={year}
                          valid={yearValid}
                          onValueChange={setYear}
                        />
                      </Field>
                      <ReleaseTypeField value={releaseType} onValueChange={setReleaseType} />
                    </AlbumEditSection>
                    <div className="grid grid-cols-2 gap-3">
                      {positions.map(({ key, label, icon, hint, value, change }) => (
                        <Field key={key} variants={found((match) => match[key], value)} onPick={change}>
                          <NumericTextField
                            label={label}
                            icon={icon}
                            hint={hint}
                            placeholder={tags[key]?.toString()}
                            maxLength={3}
                            value={value}
                            aria-invalid={!numberValid(value)}
                            onValueChange={change}
                          />
                        </Field>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </SongCard>
          </DialogBody>
        </ScrollArea>
        {searchHeight !== undefined && searched && (
          <FoundPanel
            search={search.data}
            pending={search.isPending}
            onApply={apply}
            onCover={pickCover}
            onClose={() => setSearchHeight(undefined)}
          />
        )}
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="secondary"
          disabled={search.isPending}
          onClick={() => {
            setSearchHeight(popoverBoundary?.offsetHeight)
            search.mutate({ id: track.id, query: { title, artists } })
          }}
        >
          {search.data === undefined ? 'Find online' : 'Search again'}
        </Button>
        <DialogSaveButton variant="light" disabled={blocked || save.isPending} />
      </DialogFooter>
    </DialogForm>
  )
}

/** Which album the edited tags file the song under: the album artists the form names besides the main artist, the owners the library matches albums by, whether new album artists take the whole album along, and the library album the song joins or keeps. Kept in a hook of its own, so the compiler sees its results as settled values and memoizes the album card on them instead of rebuilding it on every keystroke. */
function useAlbumPlacement(
  track: Track,
  tags: TrackTags,
  album: string,
  artists: readonly string[],
  albumArtists: readonly string[],
  keepSourceAlbum: boolean,
) {
  const { data: albums = [] } = useQuery(queries.albums())
  const main = artists[0] ?? null
  const ownOwners = ownAlbumArtists(albumArtists, main)
  // the same pair the library files an album under: its title, and the album artists or else the main artist
  const owners = ownOwners.length > 0 ? ownOwners : artists.slice(0, 1)
  const current = albums.find((item) => item.id === track.albumId)
  // new album artists under the same title hand the whole album over, as the backend does, instead of moving the song alone
  const rehomed =
    !keepSourceAlbum &&
    !sameNames(ownOwners, ownAlbumArtists(tags.albumArtists, tags.artists[0] ?? null)) &&
    current !== undefined &&
    current.title === album.trim() &&
    !ownedBy(current, owners)
  const target = rehomed ? current : findAlbum(albums, album, owners)
  const joined = target !== undefined && target.id !== track.albumId ? target : null
  const own = target?.id === track.albumId ? target : null
  return { main, ownOwners, owners, joined, own }
}

/** What each field of the form stands for in the file, shown on hover over its title; tag names go in backticks. */
const HINTS = {
  title: 'The name of the song, kept in the title tag (`TIT2`).',
  artists:
    'Who performs the song, the first one leading. The artist tag (`TPE1`) holds them as one line, and the `ARTISTS` tag lists them one by one.',
  genres: 'The styles of the song, several at once if needed, all kept in the genre tag (`TCON`).',
  composers:
    'Who wrote the music, kept in the composer tag (`TCOM`). Only the file names them; they do not become library artists.',
  lyricists:
    'Who wrote the words, kept in the lyricist tag (`TEXT`). Only the file names them; they do not become library artists.',
  comment: 'Free notes about the song, kept in the comment tag (`COMM`). Players show it but do nothing with it.',
  lyrics:
    'The words of the song, plain or timed as LRC, kept in the lyrics tag (`USLT`). Left empty, the lyrics are looked up online again.',
  disc: 'Which disc of a release with several discs the song is on, kept in the disc tag (`TPOS`).',
  track: 'The place of the song on its disc, kept in the track tag (`TRCK`). The album page orders its songs by it.',
} as const

/** A field of the form with the values the online search found for it under it. */
function Field({
  variants,
  onPick,
  className,
  children,
}: {
  variants: readonly string[]
  onPick: (value: string) => void
  className?: string
  children: ReactNode
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      {children}
      <Variants values={variants} onPick={onPick} />
    </div>
  )
}

