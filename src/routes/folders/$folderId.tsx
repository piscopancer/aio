import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { DownloadIcon, EllipsisIcon, FolderOpenIcon } from 'lucide-react'
import { Cover } from '@/components/cover'
import { DownloadDialog } from '@/components/download-dialog'
import { EmptyState } from '@/components/empty-state'
import { MetaStat, MetaStats, PageHeader } from '@/components/page-header'
import { PlayButton } from '@/components/play-button'
import { ShareTracksDropdown } from '@/components/track-menu'
import { TrackSearchActions, useTrackSearch } from '@/components/track-search-field'
import { TrackTable } from '@/components/track-table'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { reportError } from '@/lib/errors'
import { totalDuration } from '@/lib/format'
import { idParam } from '@/lib/params'
import { queries } from '@/lib/query'

export const Route = createFileRoute('/folders/$folderId')({
  params: idParam('folderId'),
  loader: ({ context, params }) => context.queryClient.ensureQueryData(queries.folder(params.folderId)),
  component: FolderPage,
})

/** Last part of a folder path, the name the folder goes by; Windows paths are split at backslashes, others at slashes. */
function folderName(path: string) {
  return path.split(/[\\/]/).findLast((part) => part !== '') ?? path
}

function FolderPage() {
  const { folderId } = Route.useParams()
  const {
    data: { folder, tracks },
  } = useSuspenseQuery(queries.folder(folderId))
  const context = { kind: 'folder', id: folder.id } as const
  const [query, setQuery] = useTrackSearch(context)
  const name = folderName(folder.path)

  return (
    <>
      <PageHeader
        // the folder icon already says what this is, so the line above the name shows where it is
        eyebrow={<span className="truncate text-foreground/80 select-text">{folder.path}</span>}
        title={name}
        cover={<Cover src={null} kind="folder" />}
        meta={
          <MetaStats>
            <MetaStat kind="songs" value={folder.trackCount} />
            {tracks.length > 0 && <MetaStat kind="length" value={totalDuration(tracks)} />}
          </MetaStats>
        }
      >
        <PlayButton context={context} disabled={tracks.length === 0} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={`More options for ${name}`} className="size-10">
              <EllipsisIcon className="size-7" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <ShareTracksDropdown tracks={tracks} />
            <DropdownMenuItem onSelect={() => void revealItemInDir(folder.path).catch(reportError)}>
              <FolderOpenIcon />
              Show in Explorer
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <TrackSearchActions query={query} onQueryChange={setQuery}>
          <DownloadDialog key={folder.id} origin={{ folder: folder.path }}>
            <Button variant="secondary">
              <DownloadIcon />
              Download more
            </Button>
          </DownloadDialog>
        </TrackSearchActions>
      </PageHeader>
      {tracks.length === 0 ? (
        <EmptyState title="No songs in this folder">Press Download more to get a song from YouTube or Spotify.</EmptyState>
      ) : (
        <TrackTable tracks={tracks} context={context} query={query} />
      )}
    </>
  )
}
