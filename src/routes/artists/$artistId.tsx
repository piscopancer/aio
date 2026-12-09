import { queryOptions, useSuspenseQuery } from '@tanstack/react-query'
import { Navigate, createFileRoute, redirect } from '@tanstack/react-router'
import { DownloadIcon, EllipsisIcon, PencilIcon } from 'lucide-react'
import { useState } from 'react'
import type { Album, ArtistId } from '@/bindings'
import { ArtistEditDialog } from '@/components/artist-edit-dialog'
import { Cover } from '@/components/cover'
import { DownloadDialog } from '@/components/download-dialog'
import { AlbumCard } from '@/components/library-cards'
import { MediaGrid } from '@/components/media-card'
import { MetaStat, MetaStats, PageHeader } from '@/components/page-header'
import { PinButton } from '@/components/pin-controls'
import { PlayButton } from '@/components/play-button'
import { TrackSearchActions, useTrackSearch } from '@/components/track-search-field'
import { TrackTable, useTrackDownloads } from '@/components/track-table'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { downloadCreditsArtist } from '@/lib/downloads'
import { totalDuration } from '@/lib/format'
import { isMissingLibraryDetail } from '@/lib/ipc'
import { idParam } from '@/lib/params'
import { queries } from '@/lib/query'

const artistPageQuery = (id: ArtistId) => queryOptions({ ...queries.artist(id), meta: { redirectOnMissing: 'artist' } })

export const Route = createFileRoute('/artists/$artistId')({
  params: idParam('artistId'),
  loader: async ({ context, params }) => {
    try {
      return await context.queryClient.fetchQuery(artistPageQuery(params.artistId))
    } catch (error) {
      if (isMissingLibraryDetail(error, 'artist')) throw redirect({ to: '/', replace: true })
      throw error
    }
  },
  component: ArtistPage,
})

function ArtistPage() {
  const { artistId } = Route.useParams()
  const {
    data: { artist, albums, appearsOn, tracks },
    error,
  } = useSuspenseQuery(artistPageQuery(artistId))
  const [editing, setEditing] = useState<ArtistId | null>(null)
  const context = { kind: 'artist', id: artist.id } as const
  const downloads = useTrackDownloads((download) => downloadCreditsArtist(download, artist))
  const [query, setQuery] = useTrackSearch(context)
  const artistAlbums = [...albums, ...appearsOn]
  // an album whose files do not say what it is counts as an album
  const short = (album: Album) => album.releaseType === 'single' || album.releaseType === 'ep'
  const openEditor = () => setEditing(artist.id)

  if (isMissingLibraryDetail(error, 'artist')) return <Navigate to="/" replace />

  return (
    <>
      <PageHeader
        eyebrow="Artist"
        title={artist.name}
        art={artist.cover}
        cover={
          <button
            type="button"
            aria-label="Edit artist details"
            className="group relative block size-full cursor-pointer overflow-hidden rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            onClick={openEditor}
          >
            <Cover src={artist.cover} kind="artist" className="size-full" />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 grid place-items-center bg-black/70 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
            >
              <PencilIcon className="size-7" />
            </span>
          </button>
        }
        onTitleClick={openEditor}
        meta={
          <>
            <MetaStats>
              <MetaStat kind="albums" value={artist.albumCount} />
              <MetaStat kind="songs" value={artist.trackCount} />
              {tracks.length > 0 && <MetaStat kind="length" value={totalDuration(tracks)} />}
            </MetaStats>
          </>
        }
      >
        <PlayButton context={context} disabled={tracks.length === 0} />
        <PinButton target={{ kind: 'artist', id: artist.id }} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={`More options for ${artist.name}`} className="size-10">
              <EllipsisIcon className="size-7" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onSelect={openEditor}>
              <PencilIcon />
              Edit details
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <TrackSearchActions query={query} onQueryChange={setQuery}>
          <DownloadDialog
            key={`download-${artist.id}`}
            origin={{ defaultFolder: true }}
            initialSearch={{ query: artist.name }}
          >
            <Button variant="secondary">
              <DownloadIcon />
              Download more
            </Button>
          </DownloadDialog>
        </TrackSearchActions>
      </PageHeader>
      {/* an album artist may have no songs of their own, only the albums below */}
      {(tracks.length > 0 || downloads.length > 0) && (
        <section className="pb-6">
          <TrackTable tracks={tracks} downloads={downloads} artistAlbums={artistAlbums} context={context} query={query} />
        </section>
      )}
      <AlbumSection title="Albums" albums={albums.filter((album) => !short(album))} showArtist={false} />
      <AlbumSection title="Singles & EPs" albums={albums.filter(short)} showArtist={false} />
      <AlbumSection title="Appears on" albums={appearsOn} showArtist />
      {editing === artist.id && (
        <ArtistEditDialog
          key={artist.id}
          artist={artist}
          albums={artistAlbums}
          tracks={tracks}
          onClose={() => setEditing((current) => (current === artist.id ? null : current))}
        />
      )}
    </>
  )
}

/** A titled grid of albums, left out when there are none. */
function AlbumSection({ title, albums, showArtist }: { title: string; albums: readonly Album[]; showArtist: boolean }) {
  if (albums.length === 0) return null
  return (
    <section className="pb-6">
      <h2 className="px-6 pb-2 text-2xl font-bold">{title}</h2>
      <MediaGrid>
        {albums.map((album) => (
          <AlbumCard key={album.id} album={album} showArtist={showArtist} />
        ))}
      </MediaGrid>
    </section>
  )
}
