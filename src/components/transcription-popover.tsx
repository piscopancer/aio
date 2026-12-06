import { useMutation, useMutationState, useQuery } from '@tanstack/react-query'
import { type RefObject, useId, useLayoutEffect, useState } from 'react'
import type { TrackId, TranscriptionMode } from '@/bindings'
import { DownloadButton, DownloadProgressButton } from '@/components/download-progress-button'
import { installAmount, toolNames, transferPercent } from '@/components/tool-install'
import { Button } from '@/components/ui/button'
import { DialogBody, DialogHeader, dialogSurfaceClass, dialogTitleClass } from '@/components/ui/dialog'
import { PopoverClose, PopoverContent } from '@/components/ui/popover'
import { ActiveTabPill, tabPillClass, tabPillListClass } from '@/components/ui/tab-pills'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { isTranscriptionRunning, mutations, queries } from '@/lib/query'
import { cn } from '@/lib/utils'

const modes = [
  { value: 'plain', label: 'Plain text' },
  { value: 'lines', label: 'Sync by line' },
  { value: 'words', label: 'Sync by word' },
] as const satisfies readonly { value: TranscriptionMode; label: string }[]

export function useTranscriptionStatus(trackId: TrackId, enabled: boolean) {
  return useQuery({ ...queries.transcription(trackId), enabled })
}

type TranscriptionPopoverProps = {
  trackId: TrackId
  onApply: (text: string) => void
  transcription: ReturnType<typeof useTranscriptionStatus>
}

export function TranscriptionPopover({
  collisionBoundary,
  contentRef,
  ...props
}: TranscriptionPopoverProps & { collisionBoundary: Element | null; contentRef: RefObject<HTMLDivElement | null> }) {
  const titleId = useId()
  const [selectedMode, setMode] = useState<TranscriptionMode>()
  const mode = selectedMode ?? props.transcription.data?.mode ?? 'lines'
  const [availableHeight, setAvailableHeight] = useState<number>()
  useLayoutEffect(() => {
    if (collisionBoundary === null) return
    const measure = () => setAvailableHeight(collisionBoundary.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(collisionBoundary)
    return () => observer.disconnect()
  }, [collisionBoundary])
  return (
    <PopoverContent
      ref={contentRef}
      side="top"
      sideOffset={0}
      align="center"
      collisionBoundary={collisionBoundary ?? undefined}
      sticky="always"
      aria-labelledby={titleId}
      style={{ maxHeight: availableHeight }}
      className={cn(
        dialogSurfaceClass,
        'flex max-h-(--radix-popover-content-available-height) w-max max-w-(--radix-popover-content-available-width) flex-col p-0 text-card-foreground',
      )}
    >
      <DialogHeader closeComponent={PopoverClose} className="items-center gap-2 px-4 py-2">
        <h2 id={titleId} className={cn(dialogTitleClass, 'text-lg')}>
          Transcribe lyrics
        </h2>
      </DialogHeader>
      <TranscriptionControls {...props} mode={mode} onModeChange={setMode} />
    </PopoverContent>
  )
}

function TranscriptionControls({
  trackId,
  onApply,
  transcription: status,
  mode,
  onModeChange,
}: TranscriptionPopoverProps & { mode: TranscriptionMode; onModeChange: (mode: TranscriptionMode) => void }) {
  const tabPillId = useId()
  const start = useMutation(mutations.startTranscription())
  const cancel = useMutation(mutations.cancelTranscription(trackId))
  const { data: tools } = useQuery(queries.downloadTools())
  const manualDownloads = useMutationState({
    filters: { mutationKey: mutations.downloadQwen().mutationKey, status: 'pending' },
    select: ({ state }) => (state.variables === 'qwen' || state.variables === 'qwenAligner' ? state.variables : undefined),
  })
  const cancelDownload = useMutation(mutations.cancelTranscriptionDownload())

  const stage = start.isPending ? undefined : status.data?.stage
  const running = isTranscriptionRunning(stage)
  const modeLocked = status.isPending || start.isPending || running
  const install =
    stage?.kind === 'installing'
      ? stage.install
      : tools?.transcriptionInstalls.find((install) => mode !== 'plain' || install.tool !== 'qwenAligner')
  const manualTool = manualDownloads.find((tool) => tool != null && (mode !== 'plain' || tool !== 'qwenAligner'))
  const tool = install?.tool ?? manualTool ?? 'qwen'
  const showToolProgress =
    tools?.cancellingTranscriptionTools.includes(tool) !== true &&
    (stage?.kind === 'installing' || (!running && (install != null || manualTool != null)))
  const showAudioProgress =
    stage?.kind === 'preparing' || stage?.kind === 'recognizing' || (start.isPending && !showToolProgress)
  const downloadingTool = install?.phase === 'downloading' ? install : undefined
  const audioPercent = stage?.kind === 'recognizing' ? stage.percent : 0
  const toolPercent = transferPercent(downloadingTool)
  const percent = showAudioProgress
    ? audioPercent
    : toolPercent === undefined
      ? undefined
      : Math.floor(toolPercent)
  const toolName = toolNames[tool]
  const progressTitle = showAudioProgress ? 'Transcribing audio' : toolName
  const toolLabel = downloadingTool ? installAmount(downloadingTool) : toolName
  const progressLabel = showAudioProgress ? `${audioPercent}%` : toolLabel
  const transcriptionProgress = start.isPending || (running && (showAudioProgress || showToolProgress))
  const result = stage?.kind === 'done' ? stage.text : null
  return (
    <DialogBody className="gap-3 px-4 py-3">
      {status.isError && (
        <p role="alert" className="text-sm text-destructive">
          Could not load transcription status.
        </p>
      )}
      <Tabs
        value={mode}
        className="gap-3"
        onValueChange={(value) => {
          if (modeLocked) return
          const nextMode = modes.find((option) => option.value === value)
          if (nextMode) onModeChange(nextMode.value)
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <TabsList aria-label="Transcription mode" className={cn(tabPillListClass, 'p-0.5')}>
            {modes.map(({ value, label }) => (
              <TabsTrigger
                key={value}
                value={value}
                disabled={modeLocked}
                className={cn(
                  tabPillClass,
                  'h-7 px-2.5 py-0 text-xs disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-transparent',
                )}
              >
                {mode === value && <ActiveTabPill layoutId={tabPillId} />}
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="flex shrink-0 items-center gap-2">
            <DownloadButton
              variant={result === null ? 'default' : 'secondary'}
              className="w-auto px-4"
              disabled={modeLocked}
              onClick={() => start.mutate({ trackId, mode })}
              progress={
                transcriptionProgress
                  ? {
                      title: progressTitle,
                      label: progressLabel,
                      percent,
                      ...(!start.isPending && { onCancel: () => cancel.mutate() }),
                      cancelLabel: 'Cancel transcription',
                      canceling: cancel.isPending,
                    }
                  : null
              }
            >
              Transcribe
            </DownloadButton>
            {showToolProgress && !transcriptionProgress && (
              <DownloadProgressButton
                title={progressTitle}
                label={progressLabel}
                percent={percent}
                onCancel={() => cancelDownload.mutate(tool)}
                cancelLabel="Cancel download"
                canceling={cancelDownload.isPending}
              />
            )}
          </div>
        </div>
        <TabsContent value={mode} tabIndex={-1} className="flex flex-col gap-2 empty:hidden">
          {result !== null && (
            <>
              <textarea
                aria-label="Transcribed lyrics"
                readOnly
                value={result}
                rows={5}
                className="block w-full min-w-0 resize-none select-text rounded-md bg-secondary px-2.5 py-1.5 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
              />
              <Button type="button" size="sm" className="self-end" onClick={() => onApply(result)}>
                Use lyrics
              </Button>
            </>
          )}
        </TabsContent>
      </Tabs>
      {stage?.kind === 'failed' && (
        <p role="alert" className="text-sm wrap-break-word text-destructive">
          {stage.message}
        </p>
      )}
    </DialogBody>
  )
}
