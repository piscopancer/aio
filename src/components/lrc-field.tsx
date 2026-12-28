import type { EditorView } from '@codemirror/view'
import { useQuery } from '@tanstack/react-query'
import { AudioLinesIcon, Maximize2Icon } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import type { Track } from '@/bindings'
import { TranscriptionPopover, useTranscriptionStatus } from '@/components/transcription-popover'
import { LrcEditor } from '@/components/lrc-editor'
import type { VersionDraft } from '@/components/lyric-versions'
import { LyricsEditorDialog } from '@/components/lyrics-editor-dialog'
import { FieldLabel, type FieldLabelProps } from '@/components/ui/field-label'
import { Popover, PopoverAnchor, PopoverTrigger } from '@/components/ui/popover'
import { queries } from '@/lib/query'
import { cn } from '@/lib/utils'

/** Text area for LRC lyrics with their time stamps and tag lines dimmed, so the sung words stand out, and a button that opens them in a large window. */
export function LrcField({
  track,
  popoverBoundary,
  openTranscription,
  label,
  icon,
  hint,
  value,
  onChange,
  className,
  children,
  versionDraft,
}: FieldLabelProps & {
  track: Track
  popoverBoundary: Element | null
  openTranscription: boolean
  label: string
  value: string
  onChange: (value: string) => void
  className?: string
  children?: ReactNode
  versionDraft: VersionDraft | undefined
}) {
  const { id: trackId } = track
  const view = useRef<EditorView>(null)
  const [expanded, setExpanded] = useState(false)
  const [transcriptionOpen, setTranscriptionOpen] = useState(false)
  const [transcriptionTrigger, setTranscriptionTrigger] = useState<HTMLButtonElement | null>(null)
  const openedTranscription = useRef(false)
  const transcriptionContent = useRef<HTMLDivElement>(null)
  const transcriptionAnchor = useMemo(
    () => ({
      current: transcriptionTrigger && {
        contextElement: transcriptionTrigger,
        getBoundingClientRect() {
          const trigger = transcriptionTrigger.getBoundingClientRect()
          const anchorY = trigger.top - 8
          if (popoverBoundary === null) return new DOMRect(trigger.left, anchorY, trigger.width, 0)
          const bounds = popoverBoundary.getBoundingClientRect()
          const height = transcriptionContent.current?.offsetHeight ?? 0
          // Anchor to the popover's bottom edge so its whole card can stick inside the dialog body.
          const bottom = Math.min(bounds.bottom, Math.max(bounds.top + height, anchorY))
          return new DOMRect(trigger.left, bottom, trigger.width, 0)
        },
      },
    }),
    [popoverBoundary, transcriptionTrigger],
  )
  const { data: tools } = useQuery(queries.downloadTools())
  const transcriptionEnabled = tools?.transcriptionEnabled === true
  const transcription = useTranscriptionStatus(trackId, transcriptionEnabled)
  const recognizing = transcription.data?.stage.kind === 'recognizing'
  useEffect(() => {
    if (!openTranscription || openedTranscription.current || !transcriptionTrigger || !popoverBoundary) return
    const frame = requestAnimationFrame(() => {
      openedTranscription.current = true
      transcriptionTrigger.scrollIntoView({ block: 'center' })
      setTranscriptionOpen(true)
    })
    return () => cancelAnimationFrame(frame)
  }, [openTranscription, popoverBoundary, transcriptionTrigger])
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <Popover open={transcriptionOpen} onOpenChange={setTranscriptionOpen}>
        <PopoverAnchor virtualRef={transcriptionAnchor} />
        <div className="flex items-center justify-between gap-2">
          {/* the editor is no form control a label can point to, so a click on the label focuses it by hand */}
          <FieldLabel icon={icon} hint={hint} onClick={() => view.current?.focus()}>
            {label}
          </FieldLabel>
          <div className="flex items-center gap-3">
            {transcriptionEnabled && (
              <PopoverTrigger
                ref={setTranscriptionTrigger}
                type="button"
                className={cn(actionClass, recognizing && 'motion-safe:animate-pulse')}
              >
                <AudioLinesIcon className="size-3.5 shrink-0" />
                Transcribe
              </PopoverTrigger>
            )}
            <button type="button" onClick={() => setExpanded(true)} className={actionClass}>
              <Maximize2Icon className="size-3.5 shrink-0" />
              Expand
            </button>
          </div>
        </div>
        {transcriptionEnabled && (
          <TranscriptionPopover
            trackId={trackId}
            collisionBoundary={popoverBoundary}
            contentRef={transcriptionContent}
            transcription={transcription}
            onApply={(text) => {
              onChange(text)
              setTranscriptionOpen(false)
            }}
          />
        )}
      </Popover>
      {children}
      {children && <FieldLabel onClick={() => view.current?.focus()}>Text</FieldLabel>}
      <LrcEditor key={versionDraft?.selected} label={label} value={value} onChange={onChange} size="field" viewRef={view} />
      {expanded && (
        <LyricsEditorDialog
          versionDraft={versionDraft}
          track={track}
          label={label}
          value={value}
          onClose={(draft) => {
            if (draft !== value) onChange(draft)
            setExpanded(false)
          }}
        />
      )}
    </div>
  )
}

const actionClass =
  'flex cursor-pointer items-center gap-1.5 text-sm font-normal text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:text-foreground'
