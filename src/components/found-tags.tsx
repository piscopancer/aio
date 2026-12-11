import { useMutation } from '@tanstack/react-query'
import { LoaderCircleIcon, XIcon } from 'lucide-react'
import { useState } from 'react'
import type { FoundCover, TagMatch, TagSearch, TagSource } from '@/bindings'
import { ChipLabel } from '@/components/chip-label'
import { AlbumDisc } from '@/components/cover'
import { coverSuggestionsLayout } from '@/components/cover-picker'
import { TumbleweedMessage } from '@/components/tumbleweed-message'
import { Button } from '@/components/ui/button'
import { dialogCloseButtonStyle } from '@/components/ui/dialog'
import { FadedScrollArea } from '@/components/ui/faded-scroll-area'
import { ScrollArea } from '@/components/ui/scroll-area'
import { mutations } from '@/lib/query'

/** How the databases the tag search asks are named to the user. */
const sourceNames = {
  acoustId: 'AcoustID',
  musicBrainz: 'MusicBrainz',
  itunesRu: 'iTunes RU',
  itunesUs: 'iTunes US',
  deezer: 'Deezer',
  bandcamp: 'Bandcamp',
  youtubeMusic: 'YouTube Music',
} as const satisfies Record<TagSource, string>

/** How many variants a field offers at most, so a busy search does not push the form apart. */
const VARIANTS_MAX = 5

/** How many found covers are offered at most. */
const COVERS_MAX = 8

const foundTagRow = 'flex items-center gap-3 rounded-md p-2'
const foundTagCover = 'size-12 shrink-0 rounded-sm'

/** Text compared the way a user reads it: case and surrounding spaces do not make two variants different. */
const comparable = (text: string) => text.trim().toLocaleLowerCase()

/** The distinct values the finds give a field, in the order found, apart from blanks and the value it holds now. */
export function variantsOf(values: readonly (string | null)[], current: string) {
  const seen = new Set([comparable(current)])
  const variants: string[] = []
  for (const value of values) {
    if (value === null || value.trim() === '' || seen.has(comparable(value))) continue
    seen.add(comparable(value))
    variants.push(value)
  }
  return variants.slice(0, VARIANTS_MAX)
}

/** Found values of one field as small buttons under it; pressing one puts it into the field. */
export function Variants({ values, onPick }: { values: readonly string[]; onPick: (value: string) => void }) {
  if (values.length === 0) return null
  return (
    <div className="flex flex-wrap gap-1">
      {values.map((value) => (
        <button
          key={value}
          type="button"
          onClick={() => onPick(value)}
          className="max-w-full cursor-pointer rounded-full bg-foreground/8 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/15 hover:text-foreground"
        >
          <ChipLabel>{value}</ChipLabel>
        </button>
      ))}
    </div>
  )
}

/** Downloads and stores a found cover, then hands its stored path to `onPick`; the cover being fetched is shown as
 * such. */
function useCoverPick(onPick: (path: string) => void) {
  const { mutate, isPending, variables } = useMutation(mutations.importFoundCover())
  return {
    pick: (cover: FoundCover) => mutate(cover.full, { onSuccess: onPick }),
    picking: (cover: FoundCover) => isPending && variables === cover.full,
  }
}

/** The covers the finds offer, as small pictures under the cover; pressing one makes it the song's cover. Pictures a
 * database names but does not have are left out. */
export function CoverVariants({ matches, onPick }: { matches: readonly TagMatch[]; onPick: (path: string) => void }) {
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set())
  const { pick, picking } = useCoverPick(onPick)
  const covers = [
    ...new Map(
      matches.flatMap((match) => (match.cover === null ? [] : [[match.cover.thumb, match.cover] as const])),
    ).values(),
  ]
    .filter((cover) => !missing.has(cover.thumb))
    .slice(0, COVERS_MAX)
  if (covers.length === 0) return null
  return (
    <FadedScrollArea className={coverSuggestionsLayout.area} viewportClassName={coverSuggestionsLayout.viewport}>
      <div className={coverSuggestionsLayout.grid}>
        {covers.map((cover) => (
          <button
            key={cover.thumb}
            type="button"
            onClick={() => pick(cover)}
            className="relative aspect-square cursor-pointer overflow-hidden rounded-full ring-primary transition-shadow hover:ring-1"
          >
            <AlbumDisc className="size-full">
              <img
                src={cover.thumb}
                alt=""
                loading="lazy"
                onError={() => setMissing((known) => new Set(known).add(cover.thumb))}
                className="size-full object-cover"
              />
            </AlbumDisc>
            {picking(cover) && (
              <span className="absolute inset-0 flex items-center justify-center bg-black/60">
                <LoaderCircleIcon className="size-4 animate-spin" />
              </span>
            )}
          </button>
        ))}
      </div>
    </FadedScrollArea>
  )
}

/** The side panel of the edit dialog listing what the online search found, each find with a button that takes all
 * its tags and its cover at once. */
export function FoundPanel({
  search: result,
  pending,
  onApply,
  onCover,
  onClose,
}: {
  search: TagSearch | undefined
  pending: boolean
  onApply: (match: TagMatch) => void
  onCover: (path: string) => void
  onClose: () => void
}) {
  const { pick, picking } = useCoverPick(onCover)
  const search = pending ? undefined : result
  const empty = search?.matches.length === 0
  return (
    <aside data-found className="flex w-80 shrink-0 flex-col border-l">
      <div className="flex shrink-0 justify-end px-4 pt-4 pb-2">
        <Button type="button" {...dialogCloseButtonStyle} aria-label="Close online tag results" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      <ScrollArea
        aria-busy={pending}
        className="min-h-0 flex-1"
        viewportClassName={empty ? '[&>div]:grid! [&>div]:min-h-full' : undefined}
      >
        <div className={empty ? 'grid place-items-center px-2 py-4' : 'flex flex-col gap-1 px-2 pb-4'}>
          {pending &&
            Array.from({ length: 3 }, (_, index) => (
              <div key={index} aria-hidden="true" className={foundTagRow}>
                <div className={`${foundTagCover} skeleton-pulse`} />
                <div className="flex min-w-0 flex-1 flex-col text-sm">
                  <div className="flex h-[1lh] items-center">
                    <div className="skeleton-pulse h-[1em] w-3/5 rounded-sm" />
                  </div>
                  <div className="flex h-[1lh] items-center">
                    <div className="skeleton-pulse h-[1em] w-2/5 rounded-sm" />
                  </div>
                  <div className="flex h-[1lh] items-center text-xs">
                    <div className="skeleton-pulse h-[1em] w-1/2 rounded-sm" />
                  </div>
                </div>
                <div className="skeleton-pulse h-8 w-14 shrink-0 rounded-full" />
              </div>
            ))}
          {search?.matches.map((match, index) => (
            <div
              // the same tags can come from two databases, so a find is told apart by its place
              key={index}
              className={`${foundTagRow} relative hover:bg-surface-hover`}
            >
              <div className={`${foundTagCover} relative overflow-hidden bg-foreground/10`}>
                {match.cover !== null && (
                  <img
                    src={match.cover.thumb}
                    alt=""
                    loading="lazy"
                    onError={(event) => event.currentTarget.remove()}
                    className="size-full object-cover"
                  />
                )}
                {match.cover !== null && picking(match.cover) && (
                  <span className="absolute inset-0 flex items-center justify-center bg-black/60">
                    <LoaderCircleIcon className="size-4 animate-spin" />
                  </span>
                )}
              </div>
              <div className="flex min-w-0 flex-1 flex-col text-sm">
                <span className="truncate font-medium">{match.title}</span>
                <span className="truncate text-muted-foreground">{match.artists.join(', ')}</span>
                <span className="truncate text-xs text-subtle-foreground">
                  {[match.album, match.year, sourceNames[match.source]].filter((part) => part != null).join(' · ')}
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="shrink-0 hover:bg-foreground/10 after:absolute after:inset-0 after:rounded-md"
                onClick={() => {
                  onApply(match)
                  if (match.cover !== null) pick(match.cover)
                }}
              >
                Use
              </Button>
            </div>
          ))}
          {empty && <TumbleweedMessage captionInFlow>Nothing found</TumbleweedMessage>}
        </div>
      </ScrollArea>
    </aside>
  )
}
