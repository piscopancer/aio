import { useIsMutating, useMutation } from '@tanstack/react-query'
import { LoaderCircleIcon } from 'lucide-react'
import type { DownloadRequest, DownloadView, FoundSong } from '@/bindings'
import { DownloadButton, DownloadProgressButton, downloadButtonSize } from '@/components/download-progress-button'
import { downloadButtonPercent, isActive, stageLabel } from '@/components/downloads-button'
import { Hint } from '@/components/hint'
import { foundDownloadRequest } from '@/lib/downloads'
import { mutations } from '@/lib/query'
import { cn } from '@/lib/utils'

export { downloadButtonSize as songDownloadButtonSize }

/** Starts a search result's download with its found tags and shows its progress in place. */
export function SongDownloadButton({
  song,
  download,
  folder,
  playlistIds,
  showDownloadHint = true,
  className,
}: {
  song: FoundSong
  download: DownloadView | undefined
  folder?: DownloadRequest['folder']
  playlistIds?: DownloadRequest['playlistIds']
  showDownloadHint?: boolean
  className?: string
}) {
  const options = mutations.startDownload(song.videoUrl, { resolveMissingArtists: true })
  const start = useMutation(options)
  const starting = useIsMutating({ mutationKey: options.mutationKey }) > 0
  const cancel = useMutation(mutations.cancelDownload())
  const stage = download?.stage
  if (download !== undefined && stage !== undefined && isActive(stage)) {
    return (
      <DownloadProgressButton
        title={song.title}
        label={stageLabel(stage)}
        percent={downloadButtonPercent(stage)}
        onCancel={() => cancel.mutate(download.id)}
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
          start.mutate(foundDownloadRequest(song, folder, playlistIds))
        }
      }}
    >
      {starting ? <LoaderCircleIcon className="animate-spin" /> : null}
    </DownloadButton>
  )
  return label === undefined ? button : <Hint label={label}>{button}</Hint>
}
