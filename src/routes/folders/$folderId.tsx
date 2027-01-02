import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { FolderOpenIcon } from 'lucide-react'
import { Cover } from '@/components/cover'
import { DownloadMoreButton } from '@/components/download-dialog'
import { EmptyState } from '@/components/empty-state'
import { ImportSongsButton } from '@/components/import-songs-button'
import { PageHeader, TrackMetaStats } from '@/components/page-header'
import { PlayButton } from '@/components/play-button'
import { PageHeaderTrackMenu } from '@/components/track-menu'
import { TrackSearchActions, useTrackSearch } from '@/components/track-search-field'
import { TrackTable, useTrackDownloads } from '@/components/track-table'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { reportError } from '@/lib/errors'
import { trackListDuration } from '@/lib/format'
import { folderContains } from '@/lib/locate'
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

const folderActionClass = 'rounded-md text-base font-normal first:rounded-l-[1.25rem] last:rounded-r-[1.25rem]'

function FolderPage() {
  const { folderId } = Route.useParams()
  const {
    data: { folder, tracks },
  } = useSuspenseQuery(queries.folder(folderId))
  const context = { kind: 'folder', id: folder.id } as const
  const downloads = useTrackDownloads(download => folderContains(folder, download.folder))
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
          <TrackMetaStats trackCount={folder.trackCount} durationMs={trackListDuration(tracks)} />
        }
      >
        <PlayButton context={context} disabled={tracks.length === 0} />
        <PageHeaderTrackMenu title={name} tracks={tracks}>
          <DropdownMenuItem onSelect={() => void revealItemInDir(folder.path).catch(reportError)}>
            <FolderOpenIcon />
            Show in Explorer
          </DropdownMenuItem>
        </PageHeaderTrackMenu>
        <TrackSearchActions query={query} onQueryChange={setQuery}>
          <div className="flex items-center gap-0.5">
            <DownloadMoreButton key={folder.id} className={folderActionClass} origin={{ folder: folder.path }} />
            <ImportSongsButton key={folder.path} className={folderActionClass} folder={folder} tracks={tracks} />
          </div>
        </TrackSearchActions>
      </PageHeader>
      {tracks.length === 0 && downloads.length === 0 ? (
        <EmptyState title="No songs in this folder">Press Download more to get a song from YouTube or Spotify.</EmptyState>
      ) : (
        <TrackTable tracks={tracks} downloads={downloads} context={context} query={query} />
      )}
    </>
  )
}
