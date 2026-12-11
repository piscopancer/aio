import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { DownloadIcon, EllipsisIcon, PencilIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { AddPlaylistSongsDialog } from '@/components/add-playlist-songs-dialog'
import { PlaylistArtwork } from '@/components/cover'
import { DownloadDialog } from '@/components/download-dialog'
import { EmptyState } from '@/components/empty-state'
import { MetaStat, MetaStats, PageHeader } from '@/components/page-header'
import { PinButton } from '@/components/pin-controls'
import { PlayButton } from '@/components/play-button'
import { type PlaylistDialog, PlaylistDialogs } from '@/components/playlist-dialogs'
import { ShareTracksDropdown } from '@/components/track-menu'
import { TrackSearchActions, useTrackSearch } from '@/components/track-search-field'
import { TrackTable, useTrackDownloads } from '@/components/track-table'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { idParam } from '@/lib/params'
import { queries } from '@/lib/query'

export const Route = createFileRoute('/playlists/$playlistId')({
  params: idParam('playlistId'),
  loader: ({ context, params }) => context.queryClient.ensureQueryData(queries.playlist(params.playlistId)),
  component: PlaylistPage,
})

function PlaylistPage() {
  const { playlistId } = Route.useParams()
  const {
    data: { playlist, tracks },
  } = useSuspenseQuery(queries.playlist(playlistId))
  const [dialog, setDialog] = useState<PlaylistDialog>(null)
  const context = { kind: 'playlist', id: playlist.id } as const
  const downloads = useTrackDownloads((download) => download.playlistIds.includes(playlist.id))
  const [query, setQuery] = useTrackSearch(context)
  const openEditor = () => setDialog('edit')

  return (
    <>
      <PageHeader
        dragCollection={tracks.length > 0 ? context : undefined}
        eyebrow="Playlist"
        title={playlist.name}
        art={playlist.cover}
        cover={
          <button
            type="button"
            aria-label="Edit playlist details"
            className="block cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            onClick={openEditor}
          >
            <PlaylistArtwork playlist={playlist} className="size-full" />
          </button>
        }
        onTitleClick={openEditor}
        meta={
          <>
            <MetaStats>
              <MetaStat kind="songs" value={playlist.trackCount} />
              {playlist.trackCount > 0 && <MetaStat kind="length" value={playlist.durationMs} />}
            </MetaStats>
          </>
        }
      >
        <PlayButton context={context} disabled={tracks.length === 0} />
        <PinButton target={{ kind: 'playlist', id: playlist.id }} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={`More options for ${playlist.name}`} className="size-10">
              <EllipsisIcon className="size-7" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onSelect={openEditor}>
              <PencilIcon />
              Edit details
            </DropdownMenuItem>
            <ShareTracksDropdown tracks={tracks} />
            <DropdownMenuItem onSelect={() => setDialog('delete')}>
              <Trash2Icon />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <TrackSearchActions query={query} onQueryChange={setQuery}>
          <AddPlaylistSongsDialog key={playlist.id} playlist={playlist} tracks={tracks} />
          <DownloadDialog key={`download-${playlist.id}`} origin={{ playlistId: playlist.id }}>
            <Button variant="secondary">
              <DownloadIcon />
              Download more
            </Button>
          </DownloadDialog>
        </TrackSearchActions>
      </PageHeader>
      {tracks.length === 0 && downloads.length === 0 ? (
        <EmptyState title="This playlist is empty">Add songs from your library or download a new song.</EmptyState>
      ) : (
        <TrackTable tracks={tracks} downloads={downloads} context={context} query={query} />
      )}
      <PlaylistDialogs playlist={playlist} open={dialog} onClose={() => setDialog(null)} />
    </>
  )
}
