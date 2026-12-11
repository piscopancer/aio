import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowUpIcon, DownloadIcon, type LucideIcon, WrenchIcon, XIcon } from 'lucide-react'
import { type ComponentProps, type ReactNode, useMemo, useState } from 'react'
import type { DownloadStage, DownloadView, PlaybackContext, Track, TrackId, TranscriptionTask } from '@/bindings'
import { ArtistLinks } from '@/components/artist-menu'
import { Cover, SourceCover } from '@/components/cover'
import {
  DownloadProgressButton,
  DownloadProgressFill,
  downloadProgressClass,
} from '@/components/download-progress-button'
import { Hint } from '@/components/hint'
import { Marquee } from '@/components/marquee'
import { PlayButton } from '@/components/play-button'
import { type TransferBytes, toolNames, transferPercent } from '@/components/tool-install'
import { TrackMenu } from '@/components/track-menu'
import { type TrackRowStatus, trackArtistText, trackTitleColor } from '@/components/track-text'
import { TumbleweedMessage } from '@/components/tumbleweed-message'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { InstallUpdateButton } from '@/components/update-section'
import { dismissToolDownload, useCompletedToolDownloads } from '@/lib/backend'
import { formatBytes } from '@/lib/format'
import { errorMessage } from '@/lib/ipc'
import { trackLocationContext, useLocateTrack } from '@/lib/locate'
import { currentItem, sameContext, usePlayer } from '@/lib/player'
import { isTranscriptionRunning, mutations, queries } from '@/lib/query'
import { editTrack, useTrackEditor } from '@/lib/track-editor'
import { type UpdateStatus, useUpdates } from '@/lib/updates'
import { cn } from '@/lib/utils'
import { useListVirtualizer } from '@/lib/virtual'

const DOWNLOAD_ROW_HEIGHT = 60
const downloadRowClass = 'group relative flex min-w-0 items-center gap-3 rounded-md p-2'
const actionableDownloadRowClass = cn(downloadRowClass, 'hover:bg-surface-hover')
const downloadArtistClass = cn(
  'pointer-events-none relative z-10 max-w-full self-start [&_a]:pointer-events-auto',
  trackArtistText,
)
type DownloadTrackActions = { track: Track; context: PlaybackContext; close: () => void }

export const downloadMoreButtonStyle = { variant: 'secondary', size: 'sm', className: 'h-7 gap-1.5 px-2.5' } as const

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

function transcriptionPercent(stage: TranscriptionTask['stage']) {
  if (stage.kind === 'recognizing') return stage.percent
  if (stage.kind === 'installing' || stage.kind === 'preparing') return 0
  return undefined
}

/** Toolbar task list with a button that fills as active tasks progress. */
export function DownloadsButton({
  onDownloadMore,
  ...props
}: Omit<ComponentProps<typeof Button>, 'children'> & { onDownloadMore: () => void }) {
  const [open, setOpen] = useState(false)
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const [dismissedUpdate, setDismissedUpdate] = useState<Extract<UpdateStatus, { kind: 'ready' }> | null>(null)
  const { data: downloads = [] } = useQuery(queries.downloads())
  const { data: tools } = useQuery(queries.downloadTools())
  const transcriptionEnabled = tools?.transcriptionEnabled === true
  const { data: transcriptionTasks } = useQuery({ ...queries.transcriptions(), enabled: transcriptionEnabled })
  const transcriptions = transcriptionEnabled ? (transcriptionTasks ?? []) : []
  const clearFinished = useMutation(mutations.clearFinishedDownloads())
  const clearTranscriptions = useMutation(mutations.clearFinishedTranscriptions())
  const cancelTools = useMutation(mutations.cancelDownloadTools())
  const cancelTranscriptionDownload = useMutation(mutations.cancelTranscriptionDownload())
  const update = useUpdates((status) => (status.kind === 'downloading' || status.kind === 'ready' ? status : null))
  const completedToolDownloads = useCompletedToolDownloads()
  const appTransfer = update === dismissedUpdate ? null : update
  const installing = tools?.installing
  const transcriptionInstalls = tools?.transcriptionInstalls ?? []
  const toolUpdates = tools?.updates ?? []
  const updateInstalls = toolUpdates.flatMap(({ install }) => (install === null ? [] : [install]))
  const installs = [...(installing == null ? [] : [installing]), ...transcriptionInstalls, ...updateInstalls]
  const completedTools = completedToolDownloads.filter(
    (tool) => !installs.some((install) => install.tool === tool) && !toolUpdates.some((update) => update.tool === tool),
  )
  const activeSystemCount =
    Number(appTransfer?.kind === 'downloading') + installs.length + toolUpdates.length - updateInstalls.length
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
  const trackActions = (trackId: TrackId): DownloadTrackActions | undefined => {
    const track = tracksById.get(trackId)
    return track && { track, context: trackLocationContext(track, folders ?? []), close }
  }
  const active = downloads.filter((d) => isActive(d.stage))
  const activeTranscriptions = transcriptions.filter(({ stage }) => isTranscriptionRunning(stage))
  const finishedTranscriptionIds = transcriptions
    .filter(({ stage }) => stage.kind === 'done' || stage.kind === 'failed')
    .map(({ trackId }) => trackId)
  const transferCount = active.length + activeSystemCount
  const activeCount = transferCount + activeTranscriptions.length
  const appDownload = appTransfer?.kind === 'downloading' ? appTransfer : undefined
  const percentages = [
    ...active.map(({ stage }) => stagePercent(stage)),
    ...installs.map(transferPercent),
    transferPercent(appDownload),
    ...activeTranscriptions.map(({ stage }) => transcriptionPercent(stage)),
  ].filter((percent) => percent !== undefined)
  const percent =
    percentages.length === 0
      ? undefined
      : percentages.reduce((sum, progress) => sum + progress, 0) / percentages.length
  const downloadSizes = [
    ...active.map(({ stage }) => (stage.kind === 'downloading' ? stage.totalBytes : null)),
    ...installs.map((install) => install.totalBytes),
    appDownload?.totalBytes,
  ].filter((size) => size != null)
  const totalSizeText =
    downloadSizes.length === transferCount ? formatBytes(downloadSizes.reduce((sum, size) => sum + size, 0)) : '—'
  const progressText = percent === undefined ? '—' : `${Math.floor(percent)}%`
  const progressSummary = transferCount > 0 ? `${progressText} / ${totalSizeText}` : progressText

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Hint label={activeCount === 0 ? 'Tasks' : progressSummary}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            aria-label={
              activeCount === 0 ? 'Tasks' : `Tasks, ${activeCount} in progress, ${progressSummary}`
            }
            className="relative inline-grid h-9 grid-cols-[2.5rem_3.5rem] gap-0 bg-surface px-0 hover:bg-surface-hover"
            {...props}
          >
            {activeCount === 0 ? (
              <DownloadIcon className="col-span-2 size-5 justify-self-center" />
            ) : (
              <>
                <span
                  aria-hidden="true"
                  className="truncate text-center text-sm leading-none font-normal text-foreground tabular-nums"
                >
                  {activeCount}
                </span>
                <span
                  aria-hidden="true"
                  className={cn('inline-flex h-8 items-center justify-center rounded-full', downloadProgressClass)}
                >
                  <DownloadProgressFill percent={percent} />
                  <span className="relative text-sm leading-none tabular-nums">
                    {progressText}
                  </span>
                </span>
              </>
            )}
          </Button>
        </PopoverTrigger>
      </Hint>
      <PopoverContent
        aria-label="Tasks"
        className="flex w-104 flex-col gap-1"
        onCloseAutoFocus={(event) => {
          if (useTrackEditor.getState().track !== null) event.preventDefault()
        }}
      >
        {hasTransfers && (
          <section aria-label="Misc" className="mb-1 flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2 pl-2">
              <h2 className="text-sm font-semibold">Misc</h2>
              <ClearButton
                disabled={completedTools.length === 0}
                onClick={() => completedTools.forEach(dismissToolDownload)}
              />
            </div>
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
                action={<InstallUpdateButton />}
                onDismiss={() => setDismissedUpdate(appTransfer)}
              />
            )}
            {installing != null && (
              <SystemDownloadRow
                title={toolNames[installing.tool]}
                subtitle={installing.phase === 'installing' ? 'Installing' : 'Downloading'}
                icon={WrenchIcon}
                bytes={installing}
                onCancel={() => cancelTools.mutate()}
                canceling={tools?.cancellingDownloadTools === true || cancelTools.isPending}
              />
            )}
            {transcriptionInstalls.map((install) => (
              <SystemDownloadRow
                key={install.tool}
                title={toolNames[install.tool]}
                subtitle={install.phase === 'installing' ? 'Installing' : 'Downloading'}
                icon={WrenchIcon}
                bytes={install}
                onCancel={() => cancelTranscriptionDownload.mutate(install.tool)}
                canceling={tools?.cancellingTranscriptionTools.includes(install.tool) === true}
              />
            ))}
            {toolUpdates.map(({ tool, install }) => (
              <SystemDownloadRow
                key={tool}
                title={toolNames[tool]}
                subtitle={install === null ? 'Updating' : install.phase === 'installing' ? 'Installing' : 'Downloading'}
                icon={WrenchIcon}
                {...(install !== null && { bytes: install })}
              />
            ))}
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
        {transcriptions.length > 0 && (
          <section aria-label="Transcriptions" className="mb-1 flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2 pl-2">
              <h2 className="text-sm font-semibold">Transcriptions</h2>
              <ClearButton
                disabled={clearTranscriptions.isPending || finishedTranscriptionIds.length === 0}
                onClick={() => clearTranscriptions.mutate(finishedTranscriptionIds)}
              />
            </div>
            <ScrollArea viewportClassName="max-h-48">
              {transcriptions.map((task) => (
                <TranscriptionTaskRow
                  key={task.trackId}
                  task={task}
                  actions={trackActions(task.trackId)}
                />
              ))}
            </ScrollArea>
          </section>
        )}
        <div className="flex items-center justify-between gap-2 pb-1 pl-2">
          <h2 className="text-sm font-semibold">Songs</h2>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              {...downloadMoreButtonStyle}
              onClick={() => {
                close()
                onDownloadMore()
              }}
            >
              Download more
            </Button>
            <ClearButton
              disabled={clearFinished.isPending || downloads.length === active.length}
              onClick={() => clearFinished.mutate()}
            />
          </div>
        </div>
        {downloads.length === 0 ? (
          <div className="px-2 pb-2">
            <TumbleweedMessage captionInFlow imageClassName="w-24" captionClassName="mt-0">
              <span className="text-muted-foreground">No downloads yet</span>
            </TumbleweedMessage>
          </div>
        ) : (
          <ScrollArea viewportRef={setScrollElement} viewportClassName="max-h-96">
            <ul ref={listRef} role="list" className="relative" style={{ height: totalSize }}>
              {items.map((row) => {
                const download = downloads[downloads.length - 1 - row.index]
                if (!download) return null
                return (
                  <DownloadRow
                    key={download.id}
                    download={download}
                    track={download.stage.kind === 'done' ? tracksById.get(download.stage.trackId) : undefined}
                    folders={folders}
                    close={close}
                    position={row.index + 1}
                    count={downloads.length}
                    height={row.size}
                    offset={row.start - scrollMargin}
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

function ClearButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-7 px-2.5 hover:bg-surface-hover"
      disabled={disabled}
      onClick={onClick}
    >
      Clear
    </Button>
  )
}

function TranscriptionTaskRow({
  task,
  actions,
}: {
  task: TranscriptionTask
  actions: DownloadTrackActions | undefined
}) {
  const { stage, trackId } = task
  const cancel = useMutation(mutations.cancelTranscription(trackId))
  const dismiss = useMutation(mutations.dismissTranscription())
  const title = actions?.track.title || 'Song'
  const hasArtists = (actions?.track.artists.length ?? 0) > 0
  const percent = transcriptionPercent(stage)
  const finished = stage.kind === 'done' || stage.kind === 'failed'
  const status = stage.kind === 'failed' ? stage.message : 'Transcribing lyrics'
  const songTitle = <Marquee className="text-base">{title}</Marquee>

  const row = (
    <div
      className={actions ? actionableDownloadRowClass : downloadRowClass}
      style={{ minHeight: DOWNLOAD_ROW_HEIGHT }}
    >
      <DownloadTrackCover actions={actions}>
        <Cover src={actions?.track.cover ?? null} kind="track" className="size-full rounded-sm" />
      </DownloadTrackCover>
      <div className="flex min-w-0 flex-1 flex-col">
        {actions === undefined ? (
          songTitle
        ) : (
          <button
            type="button"
            className="cursor-pointer text-left outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-1 focus-visible:after:ring-ring"
            onClick={() => {
              actions.close()
              editTrack(actions.track, { openTranscription: true })
            }}
          >
            {songTitle}
          </button>
        )}
        {actions && (
          <ArtistLinks artists={actions.track.artists} className={downloadArtistClass} onNavigate={actions.close} />
        )}
        {stage.kind !== 'done' && (finished || !hasArtists) && (
          <Marquee className={cn(trackArtistText, stage.kind === 'failed' && 'text-destructive')}>{status}</Marquee>
        )}
      </div>
      {finished ? (
        <DownloadDismissButton title={title} onDismiss={() => dismiss.mutate(trackId)} />
      ) : (
        <DownloadProgressButton
          title={title}
          label={percent === undefined ? status : `${percent}%`}
          percent={percent}
          onCancel={() => cancel.mutate()}
          cancelLabel={`Cancel transcription of ${title}`}
          canceling={cancel.isPending || stage.kind === 'cancelling'}
          className="z-10"
        />
      )}
    </div>
  )

  return actions ? (
    <TrackMenu track={actions.track} context={actions.context}>
      {row}
    </TrackMenu>
  ) : (
    row
  )
}

function DownloadTrackCover({
  actions,
  children,
}: Pick<ComponentProps<'div'>, 'children'> & { actions: DownloadTrackActions | undefined }) {
  return (
    <div className={cn('relative size-10 shrink-0', actions && 'z-10')}>
      {children}
      {actions && (
        <PlayButton
          context={actions.context}
          trackId={actions.track.id}
          look="ghost"
          className="absolute inset-0 size-full rounded-sm bg-black/50 text-white opacity-0 group-hover:opacity-100 hover:bg-black/65 hover:text-white focus-visible:opacity-100"
        />
      )}
    </div>
  )
}

function SystemDownloadRow({
  title,
  subtitle,
  icon: Icon,
  bytes,
  action,
  onDismiss,
  onCancel,
  canceling = false,
}: {
  title: string
  subtitle: string
  icon: LucideIcon
  bytes?: TransferBytes
  action?: ReactNode
  onDismiss?: () => void
  onCancel?: () => void
  canceling?: boolean
}) {
  const total = bytes?.totalBytes
  const progress = transferPercent(bytes)
  const percent = progress === undefined ? undefined : Math.floor(progress)
  const progressLabel =
    canceling ? 'Cancelling…' : percent !== undefined && total ? `${percent}% / ${formatBytes(total)}` : subtitle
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
          label={progressLabel}
          percent={percent}
          {...(onCancel !== undefined && { onCancel, canceling })}
        />
      ) : (
        <div className="flex shrink-0 items-center gap-2">
          {action}
          <DownloadDismissButton title={title} onDismiss={onDismiss} />
        </div>
      )}
    </div>
  )
}

function DownloadRow({
  download,
  track,
  folders,
  close,
  position,
  count,
  height,
  offset,
}: {
  download: DownloadView
  track: Track | undefined
  folders: Parameters<typeof trackLocationContext>[1] | undefined
  close: DownloadTrackActions['close']
  position: number
  count: number
  height: number
  offset: number
}) {
  const dismiss = useMutation(mutations.dismissDownload())
  const locate = useLocateTrack()
  const { stage } = download
  const actions = track && { track, context: trackLocationContext(track, folders ?? []), close }
  const status = usePlayer((state): TrackRowStatus => {
    if (!actions || currentItem(state)?.track.id !== actions.track.id) return 'idle'
    if (!state.context || !sameContext(state.context, actions.context)) return 'elsewhere'
    return state.isPlaying ? 'playing' : 'paused'
  })
  const title = <Marquee className={cn('text-base', trackTitleColor[status])}>{download.title}</Marquee>
  const row = (
    <li
      className={actions ? actionableDownloadRowClass : downloadRowClass}
      aria-posinset={position}
      aria-setsize={count}
      style={{ position: 'absolute', inset: '0 0 auto', height, transform: `translateY(${offset}px)` }}
    >
      <DownloadTrackCover actions={actions}>
        <SourceCover source={download.cover} className="size-full rounded-sm" />
      </DownloadTrackCover>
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
            className={downloadArtistClass}
            onNavigate={actions.close}
          />
        ) : (
          <Hint label={stage.kind === 'failed' ? errorMessage(stage.error) : download.folder}>
            <span className={trackArtistText}>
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

  return actions ? (
    <TrackMenu track={actions.track} context={actions.context}>
      {row}
    </TrackMenu>
  ) : (
    row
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

