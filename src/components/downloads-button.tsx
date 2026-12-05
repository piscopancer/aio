import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowUpIcon, CheckIcon, DownloadIcon, type LucideIcon, WrenchIcon, XIcon } from 'lucide-react'
import { type ComponentProps, useMemo, useState } from 'react'
import type { DownloadStage, DownloadView, PlaybackContext, Track } from '@/bindings'
import { ArtistLinks } from '@/components/artist-menu'
import { SourceCover } from '@/components/cover'
import { DownloadProgressButton, downloadButtonSize } from '@/components/download-progress-button'
import { Hint } from '@/components/hint'
import { Marquee } from '@/components/marquee'
import { PlayButton } from '@/components/play-button'
import { toolNames } from '@/components/tool-install'
import { type TrackRowStatus, trackArtistText, trackTitleColor } from '@/components/track-text'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { dismissToolDownload, useCompletedToolDownloads } from '@/lib/backend'
import { formatBytes } from '@/lib/format'
import { errorMessage } from '@/lib/ipc'
import { trackLocationContext, useLocateTrack } from '@/lib/locate'
import { currentItem, sameContext, usePlayer } from '@/lib/player'
import { mutations, queries } from '@/lib/query'
import { type UpdateStatus, useUpdates } from '@/lib/updates'
import { cn } from '@/lib/utils'
import { useListVirtualizer } from '@/lib/virtual'

const DOWNLOAD_ROW_HEIGHT = 60
const downloadRowClass = 'group relative flex min-w-0 items-center gap-3 rounded-md p-2 hover:bg-surface-hover'

/** A stage a download can still leave on its own. */
export type ActiveStage = Exclude<DownloadStage, { kind: 'done' | 'failed' }>

/** Whether the download is still running. */
export function isActive(stage: DownloadStage): stage is ActiveStage {
  return stage.kind !== 'done' && stage.kind !== 'failed'
}

/** What a running download is doing, in words: how far the transfer is and how big the file is, once the site tells it. */
export function stageLabel(stage: ActiveStage) {
  switch (stage.kind) {
    case 'queued':
      return 'Waiting to start'
    case 'downloading':
      return stage.totalBytes === null ? `${stage.percent}%` : `${stage.percent}% / ${formatBytes(stage.totalBytes)}`
    case 'converting':
      return 'Converting'
    case 'tagging':
      return 'Writing tags'
    default:
      return stage satisfies never
  }
}

export function downloadButtonPercent(stage: ActiveStage) {
  return stage.kind === 'downloading' ? stage.percent : stage.kind === 'queued' ? 0 : 100
}

/** Rough completion of a stage in percent; converting and tagging come after the transfer. */
function stagePercent(stage: DownloadStage) {
  switch (stage.kind) {
    case 'queued':
      return 0
    case 'downloading':
      return stage.percent * 0.9
    case 'converting':
      return 92
    case 'tagging':
    case 'done':
    case 'failed':
      return 100
    default:
      return stage satisfies never
  }
}

/** Toolbar button listing the downloads, kept across launches until dismissed; a ring around it fills while any of them runs. */
export function DownloadsButton({
  onDownloadMore,
  ...props
}: Omit<ComponentProps<typeof Button>, 'children'> & { onDownloadMore: () => void }) {
  const [open, setOpen] = useState(false)
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const [dismissedUpdate, setDismissedUpdate] = useState<Extract<UpdateStatus, { kind: 'ready' }> | null>(null)
  const { data: downloads = [] } = useQuery(queries.downloads())
  const clearFinished = useMutation(mutations.clearFinishedDownloads())
  const { data: tools } = useQuery(queries.downloadTools())
  const update = useUpdates((status) => (status.kind === 'downloading' || status.kind === 'ready' ? status : null))
  const completedToolDownloads = useCompletedToolDownloads()
  const appTransfer = update === dismissedUpdate ? null : update
  const installing = tools?.installing
  const updatingTool = tools?.updating === true && installing == null
  const completedTools = completedToolDownloads.filter(
    (tool) => tool !== installing?.tool && (tool !== 'ytDlp' || !updatingTool),
  )
  const activeSystemCount = Number(appTransfer?.kind === 'downloading') + Number(installing != null || updatingTool)
  const hasTransfers = activeSystemCount > 0 || appTransfer?.kind === 'ready' || completedTools.length > 0
  const { listRef, items, totalSize, scrollMargin } = useListVirtualizer<HTMLUListElement>(
    scrollElement,
    downloads.length,
    DOWNLOAD_ROW_HEIGHT,
    4,
  )
  const { data: tracks } = useQuery({ ...queries.tracks(), enabled: open })
  const { data: folders } = useQuery({ ...queries.folders(), enabled: open })
  const tracksById = useMemo(() => new Map(tracks?.map((track) => [track.id, track])), [tracks])
  const close = () => setOpen(false)
  const active = downloads.filter((d) => isActive(d.stage))
  const activeCount = active.length + activeSystemCount
  const countText = String(activeCount)
  const percent = active.length === 0 ? null : active.reduce((sum, d) => sum + stagePercent(d.stage), 0) / active.length

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Hint label="Downloads">
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={activeCount === 0 ? 'Downloads' : `Downloads, ${activeCount} in progress`}
            className="@container relative size-9 bg-surface hover:bg-surface-hover"
            {...props}
          >
            {activeCount === 0 ? (
              <DownloadIcon className="size-5" />
            ) : (
              <span
                aria-hidden="true"
                className="leading-none font-normal text-primary tabular-nums"
                style={{ fontSize: `min(0.9375rem, calc(100cqi / ${countText.length + 0.8}))` }}
              >
                {countText}
              </span>
            )}
            {percent !== null && <ProgressRing percent={percent} />}
          </Button>
        </PopoverTrigger>
      </Hint>
      <PopoverContent className="flex w-96 flex-col gap-1">
        {hasTransfers && (
          <section aria-label="Misc" className="mb-1 flex flex-col gap-1">
            <h2 className="px-2 py-1 text-sm font-semibold">Misc</h2>
            {appTransfer?.kind === 'downloading' && (
              <SystemDownloadRow
                title={`Aio update (${appTransfer.version})`}
                subtitle="Downloading"
                icon={ArrowUpIcon}
                bytes={appTransfer}
              />
            )}
            {appTransfer?.kind === 'ready' && (
              <SystemDownloadRow
                title={`Aio update (${appTransfer.version})`}
                subtitle="Ready to install"
                icon={ArrowUpIcon}
                onDismiss={() => setDismissedUpdate(appTransfer)}
              />
            )}
            {installing != null && (
              <SystemDownloadRow
                title={toolNames[installing.tool]}
                subtitle={installing.phase === 'installing' ? 'Installing' : 'Downloading'}
                icon={WrenchIcon}
                bytes={installing}
              />
            )}
            {updatingTool && <SystemDownloadRow title={toolNames.ytDlp} subtitle="Updating" icon={WrenchIcon} />}
            {completedTools.map((tool) => (
              <SystemDownloadRow
                key={tool}
                title={toolNames[tool]}
                subtitle="Ready"
                icon={WrenchIcon}
                onDismiss={() => dismissToolDownload(tool)}
              />
            ))}
          </section>
        )}
        <div className="flex items-center justify-between gap-2 pb-1 pl-2">
          <h2 className="text-sm font-semibold">Songs</h2>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-7 gap-1.5 px-2.5"
              onClick={() => {
                close()
                onDownloadMore()
              }}
            >
              <DownloadIcon className="size-3.5" />
              Download more
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2.5 hover:bg-surface-hover"
              disabled={clearFinished.isPending || downloads.length === active.length}
              onClick={() => clearFinished.mutate()}
            >
              Clear
            </Button>
          </div>
        </div>
        {downloads.length === 0 ? (
          <p className="px-2 pb-2 text-sm text-muted-foreground">No song downloads yet.</p>
        ) : (
          <ScrollArea viewportRef={setScrollElement} viewportClassName="max-h-96">
            <ul ref={listRef} role="list" className="relative" style={{ height: totalSize }}>
              {items.map((row) => {
                const download = downloads[downloads.length - 1 - row.index]
                if (!download) return null
                const track = download.stage.kind === 'done' ? tracksById.get(download.stage.trackId) : undefined
                return (
                  <DownloadRow
                    key={download.id}
                    download={download}
                    actions={track && { track, context: trackLocationContext(track, folders ?? []), close }}
                    aria-posinset={row.index + 1}
                    aria-setsize={downloads.length}
                    style={{
                      position: 'absolute',
                      inset: '0 0 auto',
                      height: row.size,
                      transform: `translateY(${row.start - scrollMargin}px)`,
                    }}
                  />
                )
              })}
            </ul>
          </ScrollArea>
        )}
      </PopoverContent>
    </Popover>
  )
}

function SystemDownloadRow({
  title,
  subtitle,
  icon: Icon,
  bytes,
  onDismiss,
}: {
  title: string
  subtitle: string
  icon: LucideIcon
  bytes?: Pick<Extract<UpdateStatus, { kind: 'downloading' }>, 'doneBytes' | 'totalBytes'>
  onDismiss?: () => void
}) {
  const total = bytes?.totalBytes
  const percent = bytes && total ? Math.min(Math.floor((bytes.doneBytes / total) * 100), 100) : undefined
  return (
    <div className={downloadRowClass} style={{ minHeight: DOWNLOAD_ROW_HEIGHT }}>
      <div className="grid size-10 shrink-0 place-items-center rounded-sm bg-foreground/10">
        <Icon aria-hidden="true" className="size-5 text-muted-foreground" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <Marquee className="text-base">{title}</Marquee>
        <span role="status" className={trackArtistText}>
          {subtitle}
        </span>
      </div>
      {onDismiss === undefined ? (
        <DownloadProgressButton
          title={title}
          label={percent !== undefined && total ? `${percent}% / ${formatBytes(total)}` : subtitle}
          percent={percent}
        />
      ) : (
        <>
          <span role="img" aria-label="Downloaded" className={cn(downloadButtonSize, 'grid place-items-center')}>
            <CheckIcon aria-hidden="true" className="size-4 text-primary" />
          </span>
          <DownloadDismissButton title={title} onDismiss={onDismiss} />
        </>
      )}
    </div>
  )
}

function DownloadRow({
  download,
  actions,
  ...rowProps
}: {
  download: DownloadView
  actions?: { track: Track; context: PlaybackContext; close: () => void } | undefined
} & Pick<ComponentProps<'li'>, 'aria-posinset' | 'aria-setsize' | 'style'>) {
  const dismiss = useMutation(mutations.dismissDownload())
  const locate = useLocateTrack()
  const { stage } = download
  const status = usePlayer((state): TrackRowStatus => {
    if (!actions || currentItem(state)?.track.id !== actions.track.id) return 'idle'
    if (!state.context || !sameContext(state.context, actions.context)) return 'elsewhere'
    return state.isPlaying ? 'playing' : 'paused'
  })
  const title = <Marquee className={cn('text-base', trackTitleColor[status])}>{download.title}</Marquee>
  return (
    <li className={downloadRowClass} {...rowProps}>
      <div className={cn('relative size-10 shrink-0', actions && 'z-10')}>
        <SourceCover source={download.cover} className="size-full rounded-sm" />
        {actions && (
          <PlayButton
            context={actions.context}
            trackId={actions.track.id}
            look="ghost"
            className="absolute inset-0 size-full rounded-sm bg-black/50 text-white opacity-0 group-hover:opacity-100 hover:bg-black/65 hover:text-white focus-visible:opacity-100"
          />
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {actions ? (
          <button
            type="button"
            className="cursor-pointer text-left outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-1 focus-visible:after:ring-ring"
            onClick={() => {
              actions.close()
              locate(actions.context, actions.track.id)
            }}
          >
            {title}
          </button>
        ) : (
          title
        )}
        {actions && actions.track.artists.length > 0 ? (
          <ArtistLinks
            artists={actions.track.artists}
            className={cn('relative z-10 max-w-full self-start', trackArtistText)}
            onNavigate={actions.close}
          />
        ) : (
          <Hint label={stage.kind === 'failed' ? errorMessage(stage.error) : download.folder}>
            <span
              className={cn(trackArtistText, stage.kind === 'failed' && 'text-destructive group-hover:text-destructive')}
            >
              <Marquee>{download.artist}</Marquee>
            </span>
          </Hint>
        )}
      </div>
      {isActive(stage) ? (
        <DownloadProgress download={download} stage={stage} />
      ) : (
        <DownloadDismissButton title={download.title} onDismiss={() => dismiss.mutate(download.id)} />
      )}
    </li>
  )
}

function DownloadDismissButton({ title, onDismiss }: { title: string; onDismiss: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={`Remove ${title} from the list`}
      className="relative z-10 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
      onClick={onDismiss}
    >
      <XIcon />
    </Button>
  )
}

/** Progress and cancellation for an active song download. */
function DownloadProgress({ download, stage }: { download: DownloadView; stage: ActiveStage }) {
  const cancel = useMutation(mutations.cancelDownload())
  return (
    <DownloadProgressButton
      title={download.title}
      label={stageLabel(stage)}
      percent={downloadButtonPercent(stage)}
      onCancel={() => cancel.mutate(download.id)}
      canceling={cancel.isPending}
    />
  )
}

/** Circle filling its positioned parent clockwise to `percent`. */
function ProgressRing({ percent }: { percent: number }) {
  const thickness = 2
  const radius = 18 - thickness / 2
  const circumference = 2 * Math.PI * radius
  return (
    <svg viewBox="0 0 36 36" className="pointer-events-none absolute inset-0 size-full -rotate-90">
      <circle cx="18" cy="18" r={radius} fill="none" strokeWidth={thickness} className="stroke-foreground/15" />
      <circle
        cx="18"
        cy="18"
        r={radius}
        fill="none"
        strokeWidth={thickness}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - percent / 100)}
        className="stroke-primary transition-[stroke-dashoffset]"
      />
    </svg>
  )
}
