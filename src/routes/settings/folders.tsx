import { useMutation, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { open } from '@tauri-apps/plugin-dialog'
import { EyeIcon, EyeOffIcon, FolderPlusIcon, RefreshCwIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import type { Folder } from '@/bindings'
import { ConfirmationDialogContent } from '@/components/confirmation-dialog-content'
import { Count, Counts } from '@/components/count'
import { Cover } from '@/components/cover'
import { HintIconButton } from '@/components/hint-icon-button'
import { LibrarySearchField } from '@/components/library-search-field'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { ProgressBar } from '@/components/ui/progress-bar'
import { ScreenReaderStatus } from '@/components/ui/screen-reader-status'
import { useScan } from '@/lib/backend'
import { plural } from '@/lib/format'
import { mutations, queries } from '@/lib/query'
import { matcher, matchesFirst } from '@/lib/search'
import { cn } from '@/lib/utils'

export const Route = createFileRoute('/settings/folders')({
  loader: ({ context }) => context.queryClient.ensureQueryData(queries.folders()),
  component: Folders,
})

function Folders() {
  const { data: folders } = useSuspenseQuery(queries.folders())
  const [query, setQuery] = useState('')
  const addFolder = useMutation(mutations.addFolder())
  const [removing, setRemoving] = useState<Folder | null>(null)
  const scan = useMutation(mutations.scan())
  const busy = addFolder.isPending || scan.isPending
  const matches = matcher(query)
  const rows = matchesFirst(folders, (folder) => matches(folder.path))

  return (
    <div className="flex min-w-0 flex-col gap-6 p-6">
      <header className="flex items-center gap-2 overflow-x-auto">
        <h1 className="text-3xl font-bold">Folders</h1>
        <Button
          className="ml-auto"
          disabled={busy}
          onClick={async () => {
            const path = await open({ directory: true, title: 'Add a music folder' })
            if (path !== null) addFolder.mutate(path)
          }}
        >
          <FolderPlusIcon />
          Add folder
        </Button>
        <Button variant="secondary" disabled={busy || folders.length === 0} onClick={() => scan.mutate()}>
          <RefreshCwIcon className={busy ? 'animate-spin' : undefined} />
          Rescan
        </Button>
        <LibrarySearchField label="Search folders" query={query} onQueryChange={setQuery} className="min-w-32" />
      </header>
      <ScanStatus />
      {query.trim() !== '' && !rows[0]?.match && <ScreenReaderStatus>No matching folders</ScreenReaderStatus>}
      <ul className="flex flex-col gap-1">
        {rows.map(({ item: folder, match }) => (
          <li
            key={folder.id}
            className={cn(
              'relative flex items-center gap-4 rounded-md p-2 hover:bg-surface-hover',
              !match && 'opacity-35',
            )}
          >
            <Link
              to="/folders/$folderId"
              params={{ folderId: folder.id }}
              className="flex min-w-0 flex-1 items-center gap-4 after:absolute after:inset-0 after:rounded-md"
            >
              <Cover src={null} kind="folder" className={cn('size-12', folder.hidden && 'opacity-50')} />
              <div className={cn('flex min-w-0 flex-1 flex-col', folder.hidden && 'opacity-50')}>
                <span className="truncate">{folder.path}</span>
                <Counts>
                  <Count kind="songs" value={folder.trackCount} />
                </Counts>
              </div>
            </Link>
            <span className="relative z-10 flex shrink-0">
              <VisibilityButton folder={folder} disabled={busy} />
            </span>
            {/* the system folder can only be hidden, so an empty slot keeps its eye in line with the others */}
            {folder.system ? (
              <span className="size-8 shrink-0" />
            ) : (
              <span className="relative z-10 flex shrink-0">
                <HintIconButton label="Remove from library" disabled={busy} onClick={() => setRemoving(folder)}>
                  <Trash2Icon />
                </HintIconButton>
              </span>
            )}
          </li>
        ))}
      </ul>
      <Dialog open={removing !== null} onOpenChange={() => setRemoving(null)}>
        {removing !== null && <RemoveConfirmation folder={removing} onDone={() => setRemoving(null)} />}
      </Dialog>
    </div>
  )
}

/** The eye that hides a folder's songs from the library, or shows them again. */
function VisibilityButton({ folder, disabled }: { folder: Folder; disabled: boolean }) {
  const setHidden = useMutation(mutations.setFolderHidden())
  return (
    <HintIconButton
      label={folder.hidden ? 'Show its songs' : 'Hide its songs'}
      disabled={disabled || setHidden.isPending}
      onClick={() => setHidden.mutate({ path: folder.path, hidden: !folder.hidden })}
    >
      {folder.hidden ? <EyeOffIcon /> : <EyeIcon />}
    </HintIconButton>
  )
}

function RemoveConfirmation({ folder, onDone }: { folder: Folder; onDone: () => void }) {
  const removeFolder = useMutation(mutations.removeFolder())
  return (
    <ConfirmationDialogContent
      title="Remove folder?"
      action="Remove"
      pending={removeFolder.isPending}
      onConfirm={() => removeFolder.mutate(folder.path, { onSuccess: onDone })}
    >
      <span className="font-semibold break-all text-foreground">{folder.path}</span> and its{' '}
      {plural(folder.trackCount, 'song')} leave the library. The files on disk stay where they are, and songs of this
      folder in your playlists show as missing until you add the folder back.
    </ConfirmationDialogContent>
  )
}

function ScanStatus() {
  const progress = useScan()
  if (progress === null) return null
  const percent = progress.total === 0 ? 0 : (progress.done / progress.total) * 100
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm text-muted-foreground">
        Reading {progress.done.toLocaleString()} of {plural(progress.total, 'file')}
      </span>
      <ProgressBar percent={percent} />
    </div>
  )
}
