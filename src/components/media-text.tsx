import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import type { DownloadId, DownloadRequest, DownloadView, Folder, PlaybackContext, Playlist, Track } from '@/bindings'
import { Cover, PlaylistArtwork, SourceCover } from '@/components/cover'
import { ToastAction } from '@/components/toast-action'
import { type DownloadOrigin, downloadHistory } from '@/lib/download-dialog-history'
import { downloadCreditsArtist, downloadsIntoAlbum } from '@/lib/downloads'
import { contextLink, folderContains, trackLocationContext, useLocateTrack } from '@/lib/locate'
import { queries } from '@/lib/query'
import { cn } from '@/lib/utils'

const miniature = 'size-3.5 rounded-sm [&>svg]:size-3'

export function MediaText({ artwork, label, onOpen }: { artwork: ReactNode; label: string; onOpen?: (() => void) | undefined }) {
  const content = (
    <>
      {artwork}
      <span className="min-w-0 wrap-anywhere">{label}</span>
    </>
  )
  const layout =
    'inline-flex w-max max-w-full items-baseline gap-1 rounded-sm bg-foreground/10 pr-1.5 pl-0.5 align-baseline text-left whitespace-normal [&>:first-child]:self-center'
  return onOpen ? (
    <button
      type="button"
      className={cn(layout, 'cursor-pointer transition-colors hover:bg-foreground/15 [&>*]:pointer-events-none')}
      onClick={onOpen}
    >
      {content}
    </button>
  ) : (
    <span className={layout}>{content}</span>
  )
}

export type DownloadLabel = Pick<DownloadRequest, 'title' | 'cover'>

export function DownloadText({ title, cover }: DownloadLabel) {
  return <MediaText label={title} artwork={<SourceCover source={cover} className={miniature} />} />
}

function downloadLocation(
  download: DownloadView,
  origin: DownloadOrigin | undefined,
  folders: readonly Folder[],
  playlists: readonly Playlist[],
): PlaybackContext | undefined {
  if (origin && 'album' in origin && downloadsIntoAlbum(download, origin.album))
    return { kind: 'album', id: origin.album.id }
  if (origin && 'artist' in origin && downloadCreditsArtist(download, origin.artist))
    return { kind: 'artist', id: origin.artist.id }

  const folder = folders.find(entry => folderContains(entry, download.folder))
  if (folder && origin && 'folder' in origin && folderContains(folder, origin.folder))
    return { kind: 'folder', id: folder.id }
  const destinations = download.playlistIds.filter(id => playlists.some(playlist => playlist.id === id))
  const playlist = origin && 'playlistId' in origin && destinations.includes(origin.playlistId)
    ? origin.playlistId : destinations[0]
  if (playlist !== undefined) return { kind: 'playlist', id: playlist }
  return folder && { kind: 'folder', id: folder.id }
}

export function DownloadLocationAction({ id, origin, onOpen }: {
  id: DownloadId | null
  origin: DownloadOrigin | undefined
  onOpen: () => void
}) {
  const locate = useLocateTrack()
  const { view } = downloadHistory.useView()
  const { data: download } = useQuery({ ...queries.downloads(), select: list => list.find(item => item.id === id) })
  const { data: folders } = useQuery(queries.folders())
  const { data: playlists } = useQuery(queries.playlists())
  if (!download || !folders || !playlists) return null
  const context = downloadLocation(download, origin, folders, playlists)
  const { stage } = download
  if (!context || stage.kind === 'failed') return null
  const open = () => {
    locate(context, stage.kind === 'done' ? stage.trackId : { downloadId: download.id }, { replace: !!view })
    onOpen()
  }
  return <ToastAction label="Show download" onOpen={open} locateDownload={!!view} />
}

export type SongLabel = { id: Track['id'] | null; title: Track['title'] }
export type PlaylistLabel = { id: Playlist['id'] | null; name: Playlist['name'] }

function useSongLocation(id: SongLabel['id']) {
  const locate = useLocateTrack()
  const { data: track } = useQuery({ ...queries.tracks(), select: tracks => tracks.find(song => song.id === id) })
  const { data: folders } = useQuery(queries.folders())
  return { locate, track, folders }
}

export function SongFolderAction({ id, onOpen }: Pick<SongLabel, 'id'> & { onOpen: () => void }) {
  const { locate, track, folders } = useSongLocation(id)
  const folder = track && folders?.find(entry => folderContains(entry, track.path))
  const open = track && folder ? () => {
    locate({ kind: 'folder', id: folder.id }, track.id)
    onOpen()
  } : undefined
  return <ToastAction label="Show song in folder" onOpen={open} />
}

export function PlaylistSongAction({ id, trackId, onOpen }: Pick<PlaylistLabel, 'id'> & {
  trackId: Track['id'] | undefined
  onOpen: () => void
}) {
  const locate = useLocateTrack()
  const open = id !== null && trackId !== undefined ? () => {
    locate({ kind: 'playlist', id }, trackId)
    onOpen()
  } : undefined
  return <ToastAction label="Show song in playlist" onOpen={open} />
}

export function SongLink({ id, title, onOpen }: SongLabel & { onOpen: () => void }) {
  const { locate, track, folders } = useSongLocation(id)
  const open = track && folders ? () => {
    locate(trackLocationContext(track, folders), track.id)
    onOpen()
  } : undefined
  return (
    <MediaText
      label={title}
      artwork={<Cover kind="track" src={track?.cover ?? null} className={miniature} />}
      onOpen={open}
    />
  )
}

export function PlaylistLink({ id, name, onOpen }: PlaylistLabel & { onOpen: () => void }) {
  const navigate = useNavigate()
  const { data: playlist } = useQuery({ ...queries.playlists(), select: lists => lists.find(list => list.id === id) })
  const open = playlist ? () => {
    void navigate(contextLink({ kind: 'playlist', id: playlist.id }))
    onOpen()
  } : undefined
  return (
    <MediaText
      label={name}
      artwork={playlist
        ? <PlaylistArtwork playlist={playlist} className={miniature} />
        : <Cover kind="playlist" src={null} className={miniature} />}
      onOpen={open}
    />
  )
}
