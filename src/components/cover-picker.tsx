import { useMutation } from '@tanstack/react-query'
import { open } from '@tauri-apps/plugin-dialog'
import { LoaderCircleIcon, XIcon } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import type { CoverChange } from '@/bindings'
import { Button } from '@/components/ui/button'
import { FadedScrollArea } from '@/components/ui/faded-scroll-area'
import { mutations } from '@/lib/query'
import { cn } from '@/lib/utils'

/** Image formats the picker offers, all of which the backend decodes. */
const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp']

export const editCoverPickerSize = 'size-36'
export const editCoverPickerGap = 'gap-4'

export function CoverSuggestions({
  className,
  listLabel,
  children,
}: { className?: string; listLabel?: string; children: ReactNode }) {
  const Grid = listLabel === undefined ? 'div' : 'ul'
  return (
    <FadedScrollArea
      className={cn(
        className,
        '@container m-[calc(-1*var(--cover-inset))] [--cover-gap:--spacing(2)] [--cover-inset:--spacing(0.5)]',
      )}
      viewportClassName="[--cover-row:calc((100cqw-var(--cover-gap)-2*var(--cover-inset))/2)] max-h-[calc(2.5*var(--cover-row)+2*var(--cover-gap)+2*var(--cover-inset))]"
    >
      <Grid aria-label={listLabel} className="grid grid-cols-2 gap-(--cover-gap) p-(--cover-inset)">
        {children}
      </Grid>
    </FadedScrollArea>
  )
}

export function useCoverChange() {
  const [cover, setCover] = useState<CoverChange>({ kind: 'keep' })
  const pickCover = (path: string | null) => setCover(path === null ? { kind: 'remove' } : { kind: 'set', path })
  const removeCover = () => pickCover(null)
  const resetCover = () => setCover({ kind: 'keep' })
  return { cover, pickCover, removeCover, resetCover }
}

/** Resolves the cover shown while an edit is still pending. */
export function shownCover(change: CoverChange, current: string | null) {
  switch (change.kind) {
    case 'keep':
      return current
    case 'set':
      return change.path
    case 'remove':
      return null
    default:
      return change satisfies never
  }
}

/** Square artwork that picks an image file on click and stores a cropped copy, with a cross that drops the image. */
export function CoverPicker({
  animated = false,
  removable,
  onPick,
  onRemove,
  onImportingChange,
  className,
  children,
}: {
  animated?: boolean
  removable: boolean
  /** Receives the path of the stored square copy. */
  onPick: (path: string) => void
  onRemove: () => void
  onImportingChange?: (importing: boolean) => void
  className?: string
  /** The artwork shown now. */
  children: ReactNode
}) {
  const importCover = useMutation(mutations.importCover())
  const label = 'Upload'
  return (
    <div data-busy={importCover.isPending} className={cn('group relative aspect-square shrink-0', className)}>
      <button
        type="button"
        aria-label={label}
        disabled={importCover.isPending}
        className="size-full cursor-pointer rounded-md outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
        onClick={async () => {
          const file = await open({
            title: 'Choose an image',
            filters: [{ name: 'Images', extensions: animated ? [...IMAGE_EXTENSIONS, 'gif'] : IMAGE_EXTENSIONS }],
          })
          if (file !== null) {
            onImportingChange?.(true)
            importCover.mutate(file, { onSuccess: onPick, onSettled: () => onImportingChange?.(false) })
          }
        }}
      >
        <div className="size-full transition-[filter] group-hover:brightness-40 group-has-focus-visible:brightness-40 group-data-[busy=true]:brightness-40">
          {children}
        </div>
        <span
          aria-hidden="true"
          className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm font-semibold opacity-0 transition-opacity group-hover:opacity-100 group-has-focus-visible:opacity-100 group-data-[busy=true]:opacity-100"
        >
          {importCover.isPending && <LoaderCircleIcon className="size-8 animate-spin" />}
          {label}
        </span>
      </button>
      {removable && (
        <Button
          type="button"
          size="icon"
          aria-label="Remove image"
          className="absolute top-2 right-2 bg-black/70 text-foreground opacity-0 group-hover:opacity-100 hover:bg-black focus-visible:opacity-100"
          onClick={onRemove}
        >
          <XIcon />
        </Button>
      )}
    </div>
  )
}
