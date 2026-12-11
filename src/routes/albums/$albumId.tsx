import { queryOptions, useSuspenseQuery } from '@tanstack/react-query'
import { Navigate, createFileRoute, redirect } from '@tanstack/react-router'
import { DownloadIcon, EllipsisIcon, PencilIcon } from 'lucide-react'
import { useState } from 'react'
import type { AlbumId } from '@/bindings'
import { AlbumEditDialog } from '@/components/album-edit-dialog'
import { ArtistLinks } from '@/components/artist-menu'
import { AlbumCover } from '@/components/cover'
import { DownloadDialog } from '@/components/download-dialog'
import { MetaStat, MetaStats, PageHeader } from '@/components/page-header'
import { PinButton } from '@/components/pin-controls'
import { PlayButton } from '@/components/play-button'
import { ShareTracksDropdown } from '@/components/track-menu'
import { TrackSearchActions, useTrackSearch } from '@/components/track-search-field'
import { TrackTable, useTrackDownloads } from '@/components/track-table'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { downloadsIntoAlbum } from '@/lib/downloads'
import { releaseLabel } from '@/lib/format'
import { isMissingLibraryDetail } from '@/lib/ipc'
import { idParam } from '@/lib/params'
import { queries } from '@/lib/query'

const albumPageQuery = (id: AlbumId) => queryOptions({ ...queries.album(id), meta: { redirectOnMissing: 'album' } })

export const Route = createFileRoute('/albums/$albumId')({
  params: idParam('albumId'),
  loader: async ({ context, params }) => {
    try {
      return await context.queryClient.fetchQuery(albumPageQuery(params.albumId))
    } catch (error) {
      if (isMissingLibraryDetail(error, 'album')) throw redirect({ to: '/', replace: true })
      throw error
    }
  },
  component: AlbumPage,
})

function AlbumPage() {
  const { albumId } = Route.useParams()
  const {
    data: { album, tracks },
    error,
  } = useSuspenseQuery(albumPageQuery(albumId))
  const [editing, setEditing] = useState<AlbumId | null>(null)
  const context = { kind: 'album', id: album.id } as const
  const downloads = useTrackDownloads((download) => downloadsIntoAlbum(download, album))
  const [query, setQuery] = useTrackSearch(context)
  const downloadQuery = [...album.artists.map(({ name }) => name), album.title].join(' ')
  const openEditor = () => setEditing(album.id)

  if (isMissingLibraryDetail(error, 'album')) return <Navigate to="/" replace />

  return (
    <>
      <PageHeader
        dragCollection={tracks.length > 0 ? context : undefined}
        eyebrow={releaseLabel(album)}
        title={album.title}
        art={album.cover}
        cover={
          <button
            type="button"
            aria-label="Edit album details"
            className="block cursor-pointer rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            onClick={openEditor}
          >
            <AlbumCover src={album.cover} albumId={album.id} className="size-full" />
          </button>
        }
        onTitleClick={openEditor}
        meta={
          <>
            {album.artists.length > 0 && (
              <ArtistLinks artists={album.artists} className="min-w-0 font-semibold text-foreground" />
            )}
            <MetaStats>
              {album.year !== null && <MetaStat kind="year" value={album.year} />}
              <MetaStat kind="songs" value={album.trackCount} />
              <MetaStat kind="length" value={album.durationMs} />
            </MetaStats>
          </>
        }
      >
        <PlayButton context={context} />
        <PinButton target={{ kind: 'album', id: album.id }} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={`More options for ${album.title}`} className="size-10">
              <EllipsisIcon className="size-7" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onSelect={openEditor}>
              <PencilIcon />
              Edit details
            </DropdownMenuItem>
            <ShareTracksDropdown tracks={tracks} />
          </DropdownMenuContent>
        </DropdownMenu>
        <TrackSearchActions query={query} onQueryChange={setQuery}>
          <DownloadDialog key={album.id} origin={{ defaultFolder: true }} initialSearch={{ query: downloadQuery }}>
            <Button variant="secondary">
              <DownloadIcon />
              Download more
            </Button>
          </DownloadDialog>
        </TrackSearchActions>
      </PageHeader>
      <TrackTable tracks={tracks} downloads={downloads} context={context} query={query} />
      {editing === album.id && (
        <AlbumEditDialog
          key={album.id}
          album={album}
          onClose={() => setEditing((current) => (current === album.id ? null : current))}
        />
      )}
    </>
  )
}
