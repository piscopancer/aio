import { CalendarDaysIcon, Disc3Icon, ShapesIcon, UsersIcon } from 'lucide-react'
import { type ComponentProps, type ReactNode, useId } from 'react'
import type { ReleaseType } from '@/bindings'
import { AlbumCover } from '@/components/cover'
import { CoverPicker, editCoverPickerGap, editCoverPickerSize } from '@/components/cover-picker'
import { ArtistsField } from '@/components/library-fields'
import { YEAR_PATTERN, digitsOf } from '@/components/song-card'
import { FieldLabel } from '@/components/ui/field-label'
import { TextField } from '@/components/ui/text-field'
import { RELEASE_TYPE_LABELS } from '@/lib/format'
import { cn } from '@/lib/utils'

export const ALBUM_TITLE_HINT =
  'The name of the album, kept in the album tag (`TALB`). Songs with the same album title and album artists make up one album.'

export const albumYearValid = (year: string) => year === '' || YEAR_PATTERN.test(year)

const RELEASE_TYPES = Object.keys(RELEASE_TYPE_LABELS) as ReleaseType[] // keys of a literal record keyed by the union

/** Album fields shared by the song tag editor and the album editor. */
export function AlbumEditSection({
  artwork,
  children,
  card = true,
}: {
  artwork: ReactNode
  children: ReactNode
  card?: boolean
}) {
  const headingId = useId()
  const fields = (
    <div className={cn('flex', editCoverPickerGap)}>
      {artwork}
      <div className="grid min-w-0 flex-1 grid-cols-[4.5rem_1fr] content-start gap-3">{children}</div>
    </div>
  )

  if (!card) return fields

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 rounded-lg border p-3">
      <h3 id={headingId} className="flex items-center gap-1.5 text-sm font-semibold">
        <Disc3Icon className="size-4 text-muted-foreground" />
        Album
      </h3>
      {fields}
    </section>
  )
}

export function AlbumEditCoverPicker({
  src,
  albumId,
  ...props
}: Pick<ComponentProps<typeof AlbumCover>, 'src' | 'albumId'> &
  Pick<ComponentProps<typeof CoverPicker>, 'onPick' | 'onRemove' | 'onImportingChange'>) {
  return (
    <CoverPicker {...props} removable={src !== null} className={editCoverPickerSize}>
      <AlbumCover src={src} albumId={albumId} className="size-full shadow-lg" />
    </CoverPicker>
  )
}

export function AlbumArtistsField({
  value,
  onValueChange,
  placeholder,
}: Pick<ComponentProps<typeof ArtistsField>, 'value' | 'onValueChange' | 'placeholder'>) {
  return (
    <ArtistsField
      icon={UsersIcon}
      hint="Whose album this is, kept in the album artist tag (`TPE2`). Players group albums by it, so every song of the album carries the same artists."
      placeholder={placeholder}
      value={value}
      onValueChange={onValueChange}
      className="col-span-2"
    />
  )
}

export function AlbumYearField({
  value,
  onValueChange,
  placeholder,
  disabled,
  valid = albumYearValid(value),
}: {
  value: string
  onValueChange: (value: string) => void
  placeholder?: string | undefined
  disabled?: boolean
  valid?: boolean
}) {
  return (
    <TextField
      label="Year"
      icon={CalendarDaysIcon}
      hint="When the album came out, kept in the date tag (`TDRC`). Every song of the album carries the same year."
      placeholder={placeholder}
      inputMode="numeric"
      maxLength={4}
      value={value}
      disabled={disabled}
      aria-invalid={!valid}
      onChange={(event) => onValueChange(digitsOf(event.target.value))}
      className="[&_input]:tabular-nums"
    />
  )
}

/** Pressing the selected type again clears it. */
export function ReleaseTypeField({
  value,
  onValueChange,
  disabled,
}: {
  value: ReleaseType | null
  onValueChange: (value: ReleaseType | null) => void
  disabled?: boolean
}) {
  const labelId = useId()
  return (
    <div role="group" aria-labelledby={labelId} className="flex min-w-0 flex-col gap-1.5">
      <FieldLabel
        id={labelId}
        icon={ShapesIcon}
        hint="Whether the release is an album, a single or an EP, kept in the `MusicBrainz Album Type` tag. The artist page puts singles and EPs in their own section."
      >
        Type
      </FieldLabel>
      <div className="flex h-10 gap-1 rounded-md bg-secondary p-1">
        {RELEASE_TYPES.map((type) => (
          <button
            key={type}
            type="button"
            aria-pressed={value === type}
            disabled={disabled}
            onClick={() => onValueChange(value === type ? null : type)}
            className="flex-1 cursor-pointer rounded text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50 aria-pressed:bg-foreground/15 aria-pressed:text-foreground"
          >
            {RELEASE_TYPE_LABELS[type]}
          </button>
        ))}
      </div>
    </div>
  )
}
