import { useMutation, useQuery } from '@tanstack/react-query'
import { LoaderCircleIcon } from 'lucide-react'
import type { DownloadRequest, DownloadView, FoundSong } from '@/bindings'
import { DownloadButton, DownloadProgressButton, downloadButtonSize } from '@/components/download-progress-button'
import { linkService } from '@/components/service-icon'
import { Hint } from '@/components/hint'
import type { DownloadOrigin } from '@/lib/download-dialog-history'
import { foundDownloadRequest, isActiveDownload, songDownloadProgress, useDownloadStart } from '@/lib/downloads'
import { mutations, queries } from '@/lib/query'
import { cn } from '@/lib/utils'

export { downloadButtonSize as songDownloadButtonSize }

function indexSongDownloads(downloads: readonly DownloadView[]) {
  const latest = new Map<DownloadView['videoUrl'], DownloadView>()
  const active = new Map<DownloadView['videoUrl'], DownloadView>()
  for (const download of downloads) {
    latest.set(download.videoUrl, download)
    if (isActiveDownload(download.stage)) active.set(download.videoUrl, download)
  }
  return { latest, active }
}

const songDownloadIndexes = new WeakMap<readonly DownloadView[], ReturnType<typeof indexSongDownloads>>()

/** Reuse the URL index across result buttons observing the same download snapshot. */
function songDownloadIndex(downloads: readonly DownloadView[]) {
  const cached = songDownloadIndexes.get(downloads)
  if (cached !== undefined) return cached
  const index = indexSongDownloads(downloads)
  songDownloadIndexes.set(downloads, index)
  return index
}

export function useSongDownload(song: FoundSong, activeDownloadsOnly: boolean, origin?: DownloadOrigin) {
  const { start, starting } = useDownloadStart(
    mutations.startDownload(song.videoUrl, { origin, resolveMissingArtists: linkService(song.videoUrl) !== null }),
  )
  const { data: download } = useQuery({
    ...queries.downloads(),
    select: (downloads) => {
      const { latest, active } = songDownloadIndex(downloads)
      const match = (activeDownloadsOnly ? active : latest).get(song.videoUrl)
      if (match !== undefined && isActiveDownload(match.stage)) return { id: match.id, stage: match.stage }
      return undefined
    },
  })
  return { start, starting, download }
}

/** Starts a search result's download with its found tags and shows its progress in place. */
export function SongDownloadButton({
  song,
  activeDownloadsOnly,
  origin,
  folder,
  playlistIds,
  showDownloadHint = true,
  onQueued,
  className,
}: {
  song: FoundSong
  activeDownloadsOnly: boolean
  origin?: DownloadOrigin
  folder?: DownloadRequest['folder']
  playlistIds?: DownloadRequest['playlistIds']
  showDownloadHint?: boolean
  onQueued?: () => void
  className?: string
}) {
  const { start, starting, download } = useSongDownload(song, activeDownloadsOnly, origin)
  const cancel = useMutation(mutations.cancelDownload())
  if (download !== undefined) {
    const { id, stage } = download
    return (
      <DownloadProgressButton
        title={song.title}
        {...songDownloadProgress(stage)}
        onCancel={() => cancel.mutate(id)}
        canceling={cancel.isPending}
        className={className}
      />
    )
  }
  const idleHint = showDownloadHint ? 'Download song' : undefined
  const label = starting ? 'Starting download…' : idleHint

  const button = (
    <DownloadButton
      data-song-download
      aria-label={`Download ${song.title}`}
      aria-disabled={starting}
      className={cn(starting && 'bg-primary hover:bg-primary', className)}
      onClick={(event) => {
        event.stopPropagation()
        if (!starting) {
          start(foundDownloadRequest(song, folder, playlistIds), onQueued ? { onSuccess: onQueued } : undefined)
        }
      }}
    >
      {starting ? <LoaderCircleIcon className="animate-spin" /> : null}
    </DownloadButton>
  )
  return label === undefined ? button : <Hint label={label}>{button}</Hint>
}
