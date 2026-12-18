import { CalendarDaysIcon, Disc3Icon, ShapesIcon, UsersIcon } from 'lucide-react'
import { type ComponentProps, type ReactNode, useId } from 'react'
import type { ReleaseType } from '@/bindings'
import { AlbumCover } from '@/components/cover'
import { CoverPicker, editCoverPickerGap, editCoverPickerSize } from '@/components/cover-picker'
import { ArtistsField } from '@/components/library-fields'
import { FieldLabel } from '@/components/ui/field-label'
import { PillTabsTrigger, tabPillListClass } from '@/components/ui/tab-pills'
import { Tabs, TabsList } from '@/components/ui/tabs'
import { NumericTextField } from '@/components/ui/text-field'
import { RELEASE_TYPE_LABELS } from '@/lib/format'
import { cn } from '@/lib/utils'

export const ALBUM_TITLE_HINT =
  'The name of the album, kept in the album tag (`TALB`). Songs with the same album title and album artists make up one album.'

/** A year tag as typed, either empty or four digits. */
export const albumYearValid = (year: string) => year === '' || /^\d{4}$/.test(year)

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
    <NumericTextField
      label="Year"
      icon={CalendarDaysIcon}
      hint="When the album came out, kept in the date tag (`TDRC`). Every song of the album carries the same year."
      placeholder={placeholder}
      maxLength={4}
      value={value}
      disabled={disabled}
      aria-invalid={!valid}
      onValueChange={onValueChange}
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
      <Tabs value={value ?? ''} activationMode="manual">
        <TabsList aria-labelledby={labelId} className={tabPillListClass}>
          {RELEASE_TYPES.map((type) => (
            <PillTabsTrigger
              key={type}
              value={type}
              activeLayoutId={value === type ? labelId : undefined}
              disabled={disabled}
              onClick={() => onValueChange(value === type ? null : type)}
              className="flex-1 justify-center px-2 disabled:pointer-events-none disabled:opacity-50"
            >
              {RELEASE_TYPE_LABELS[type]}
            </PillTabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </div>
  )
}
