import { useIsMutating, useMutation } from '@tanstack/react-query'
import { CheckIcon, CircleAlertIcon, DownloadIcon, LoaderCircleIcon } from 'lucide-react'
import type { DownloadRequest, DownloadView, FoundSong } from '@/bindings'
import { DownloadProgressButton, downloadButtonSize } from '@/components/download-progress-button'
import { downloadButtonPercent, isActive, stageLabel } from '@/components/downloads-button'
import { Hint } from '@/components/hint'
import { Button } from '@/components/ui/button'
import { foundDownloadRequest } from '@/lib/downloads'
import { errorMessage } from '@/lib/ipc'
import { mutations } from '@/lib/query'
import { cn } from '@/lib/utils'

export { downloadButtonSize as songDownloadButtonSize }

/** Starts a search result's download with its found tags and shows its progress in place. */
export function SongDownloadButton({
  song,
  download,
  folder,
  playlistIds,
  className,
}: {
  song: FoundSong
  download: DownloadView | undefined
  folder?: DownloadRequest['folder']
  playlistIds?: DownloadRequest['playlistIds']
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
  const done = stage?.kind === 'done'
  const failed = stage?.kind === 'failed'
  const label = starting
    ? 'Starting download…'
    : done
      ? 'Downloaded'
      : failed
        ? `${errorMessage(stage.error)}. Click to try again`
        : 'Download song'

  return (
    <Hint label={label}>
      <Button
        type="button"
        size="sm"
        data-song-download
        aria-label={done ? `${song.title} downloaded` : `Download ${song.title}`}
        aria-disabled={starting || done}
        className={cn(
          'group/download px-0 text-black tabular-nums',
          downloadButtonSize,
          starting ? 'hover:bg-primary' : 'bg-foreground/10 hover:bg-foreground/15',
          done && 'cursor-default hover:bg-foreground/10',
          className,
        )}
        onClick={(event) => {
          event.stopPropagation()
          if (!starting && !done) {
            start.mutate(foundDownloadRequest(song, folder, playlistIds))
          }
        }}
      >
        {starting ? (
          <LoaderCircleIcon className="animate-spin" />
        ) : done ? (
          <CheckIcon className="text-primary" />
        ) : failed ? (
          <CircleAlertIcon className="text-destructive" />
        ) : (
          <DownloadIcon className="text-white" />
        )}
      </Button>
    </Hint>
  )
}
