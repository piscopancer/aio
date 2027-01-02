import type { EditorView } from '@codemirror/view'
import { useQuery } from '@tanstack/react-query'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { ClockIcon, MicVocalIcon } from 'lucide-react'
import { type ReactNode, useMemo, useRef, useState } from 'react'
import type { LyricsMatch, Track } from '@/bindings'
import { LrcEditor } from '@/components/lrc-editor'
import { SyncedLyrics } from '@/components/lyrics-panel'
import { Marquee } from '@/components/marquee'
import { trackTableHeaderClass, trackTableRowClass } from '@/components/track-row-layout'
import { TrackDuration } from '@/components/track-table-cells'
import { TumbleweedMessage } from '@/components/tumbleweed-message'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTrigger } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { TextSkeletonLine } from '@/components/ui/text-skeleton'
import { reportError } from '@/lib/errors'
import { errorContext } from '@/lib/toasts'
import { LyricsDraft } from '@/lib/lrc'
import { usePausedPreviewPosition } from '@/lib/preview'
import { queries } from '@/lib/query'
import { cn } from '@/lib/utils'

export const lyricsPreviewDialogClass = 'h-[44rem] w-[calc(100%-2rem)] max-w-5xl'
const columns = 'grid-cols-[minmax(0,1fr)_3rem_4rem] gap-2'
const rowClass = cn(trackTableRowClass, columns, 'h-14 px-2')

type Playback = {
  track: Track
  clock: () => number
  onSeek: (ms: number) => void
}

function MatchPreview({ text, track, clock, onSeek }: Playback & { text: string }) {
  const draft = useMemo(() => new LyricsDraft(text, track.durationMs), [text, track.durationMs])
  return <LyricsPreview draft={draft} text={text} clock={clock} onSeek={onSeek} />
}

export function LyricsPreview({
  draft,
  text,
  clock,
  onSeek,
}: Pick<Playback, 'clock' | 'onSeek'> & { draft: LyricsDraft; text: string }) {
  const preview = useRef<EditorView>(null)
  const pausedPosition = usePausedPreviewPosition()
  const { lines, backing } = useMemo(() => {
    const lines = draft.rows.filter((row): row is typeof row & { startMs: number } => row.startMs !== null)
    return { lines, backing: lines.map((line) => line.backing) }
  }, [draft])

  if (!lines.length) {
    return <LrcEditor label="Lyrics" size="large" readOnly viewRef={preview} value={text} />
  }
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <SyncedLyrics
        lines={lines}
        backing={backing}
        duration={draft.duration}
        size="panel"
        clock={clock}
        pausedPosition={pausedPosition}
        onSeek={onSeek}
      />
    </div>
  )
}

export function FindLyricsDialog({
  track,
  transport,
  clock,
  onSeek,
  onApply,
}: Playback & {
  transport: ReactNode
  onApply: (text: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<LyricsMatch['id'] | null>(null)
  const { data, isPending, error } = useQuery({ ...queries.lyricsMatches(track.id), enabled: open })
  const current = data?.find((item) => item.id === selected) ?? data?.[0]

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="secondary">
          <MicVocalIcon /> Find lyrics
        </Button>
      </DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className={lyricsPreviewDialogClass}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <DialogHeader heading="Find lyrics" />
        <div className="mx-4 mt-4 mb-1 flex min-h-0 flex-1 overflow-hidden rounded-lg bg-surface">
          <ScrollArea className="w-80 shrink-0 border-r" aria-busy={isPending}>
            <table className="block px-2 pb-4 text-left text-sm">
              <thead className="contents">
                <tr className={cn(trackTableHeaderClass, columns, '-mx-2 px-4 *:font-normal')}>
                  <th scope="col">Title</th>
                  <th scope="col" className="text-right">
                    Lines
                  </th>
                  <th scope="col">
                    <ClockIcon aria-label="Duration" className="ml-auto size-4" />
                  </th>
                </tr>
              </thead>
              <tbody className="grid grid-cols-1 gap-1">
                {isPending &&
                  Array.from({ length: 3 }, (_, index) => (
                    <tr key={index} aria-hidden="true" className={cn(rowClass, 'pointer-events-none')}>
                      <td>
                        <TextSkeletonLine barClassName="w-3/5" />
                        <TextSkeletonLine barClassName="w-2/5" />
                      </td>
                      <td>
                        <TextSkeletonLine barClassName="ml-auto w-6" />
                      </td>
                      <td>
                        <TextSkeletonLine barClassName="ml-auto w-9" />
                      </td>
                    </tr>
                  ))}
                {data?.map((item) => (
                  <tr key={item.id} className={cn(rowClass, 'relative', current?.id === item.id && 'bg-foreground/5')}>
                    <td className="min-w-0">
                      <button
                        type="button"
                        aria-pressed={current?.id === item.id}
                        onClick={() => setSelected(item.id)}
                        className="block w-full cursor-pointer text-left after:absolute after:inset-0"
                      >
                        <Marquee className="font-medium">{item.title}</Marquee>
                        <Marquee className="text-muted-foreground">{item.artist}</Marquee>
                      </button>
                    </td>
                    <td className="text-right text-muted-foreground tabular-nums">
                      {item.text.trimEnd().split('\n').length}
                    </td>
                    <td className="text-right">
                      <TrackDuration durationMs={item.durationMs} className="text-muted-foreground tabular-nums" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollArea>
          {current ? (
            <MatchPreview key={current.id} text={current.text} track={track} clock={clock} onSeek={onSeek} />
          ) : (
            !isPending && (
              <div className="grid flex-1 place-items-center p-6 text-sm text-muted-foreground">
                {error ? (
                  <p role="alert">{error.message}</p>
                ) : (
                  <TumbleweedMessage captionInFlow>No lyrics found</TumbleweedMessage>
                )}
              </div>
            )
          )}
        </div>
        {transport}
        {current && (
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() =>
                void writeText(current.text).catch((cause: unknown) => reportError(cause, errorContext.lyrics))
              }
            >
              Copy
            </Button>
            <Button
              type="button"
              variant="light"
              onClick={() => {
                onApply(current.text)
                setOpen(false)
              }}
            >
              Apply
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}
