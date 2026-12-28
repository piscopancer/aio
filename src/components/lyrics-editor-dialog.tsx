import { isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
import { replaceEqualDeep } from '@tanstack/react-query'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import type { EditorView } from '@codemirror/view'
import {
  BlendIcon,
  GripVerticalIcon,
  CircleDotIcon,
  ListMinusIcon,
  ListTreeIcon,
  LocateFixedIcon,
  MinusIcon,
  ScissorsIcon,
  MicVocalIcon,
  PanelRightIcon,
  PlayIcon,
  PlusIcon,
  Redo2Icon,
  StepBackIcon,
  StepForwardIcon,
  Trash2Icon,
  Undo2Icon,
  WholeWordIcon,
} from 'lucide-react'
import { easeInOut } from 'motion/react'
import {
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  memo,
  useCallback,
  useLayoutEffect,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { create } from 'zustand'
import type { Track } from '@/bindings'
import { Cover } from '@/components/cover'
import { VolumeControl } from '@/components/player-bar'
import { PlayerSlider } from '@/components/player-slider'
import { PlayerTrackText } from '@/components/player-track-text'
import { credit, MS_PER_SECOND } from '@/lib/format'
import { PreviewIcon } from '@/components/found-song-row'
import { Hint } from '@/components/hint'
import { Halftone } from '@/components/halftone'
import { HintIconButton } from '@/components/hint-icon-button'
import { VersionPicker, type VersionDraft } from '@/components/lyric-versions'
import { LrcEditor } from '@/components/lrc-editor'
import { FindLyricsDialog, LyricsPreview, lyricsPreviewDialogClass } from '@/components/find-lyrics-dialog'
import { type LyricCursor, LyricProgress, createLyricPainter } from '@/components/lyric-progress'
import { SeekBar } from '@/components/seek-bar'
import { Button } from '@/components/ui/button'
import { SelectionCheckbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { PillTabsTrigger, tabPillListClass } from '@/components/ui/tab-pills'
import { Tabs, TabsContent, TabsList } from '@/components/ui/tabs'
import {
  LyricsDraft,
  STEP_MS,
  type Target,
  USER_SCROLL_HOLD_MS,
  type WordSelection,
  formatTime,
  lineTarget,
  lyricProgress,
  parseTime,
} from '@/lib/lrc'
import { SEEK_STEP_SECONDS } from '@/lib/player'
import {
  beginChapterPreview,
  editorPosition,
  pausePreview,
  playLyricsPreview,
  seekPreview,
  setEditorPreviewRate,
  usePausedPreviewPosition,
  usePreview,
} from '@/lib/preview'
import { useShortcutOverride } from '@/lib/shortcuts'
import { cn } from '@/lib/utils'

const useLyricsPreviewVisible = create<boolean>(() => true)
const wordLayouts = [
  { value: 'inline', label: 'Inline', icon: ListMinusIcon },
  { value: 'stacked', label: 'Stacked', icon: ListTreeIcon },
] as const
const undoKeys = ['Ctrl', 'Z'] as const
const redoKeys = [undoKeys[0], 'Shift', undoKeys[1]] as const
const stepMs = (shift: boolean) => (shift ? 100 : 50)
const toolbarGroupClass = 'flex items-center gap-0.5'
const toolbarItemClass =
  'h-10 rounded-md bg-(--button-secondary-background) text-foreground first:rounded-l-[1.25rem] last:rounded-r-[1.25rem] hover:bg-foreground/10'
const toolbarIconClass = cn(toolbarItemClass, 'w-10')
const toolbarLabelClass = cn(toolbarItemClass, 'flex items-center gap-2 px-3 text-sm font-semibold')
type Song = { track: Track }
type LineCaret = { range: Range; editor: HTMLDivElement } & ({ text: string } | { words: WordSelection })
type FieldTarget = Target & { inStack?: boolean; continueWords?: boolean }
type PendingCaret = number | 'token' | null

export function LyricsEditorDialog({
  track,
  label,
  value,
  versionDraft,
  onClose,
}: Song & {
  label: string
  value: string
  versionDraft: VersionDraft | undefined
  onClose: (value: string) => void
}) {
  const { id: trackId, durationMs } = track
  const view = useRef<EditorView>(null)
  const centerLine = useRef<(() => void) | null>(null)
  const pendingCaret = useRef<PendingCaret>(null)
  const [{ text, draft }, setSnapshot] = useState(() => ({ text: value, draft: new LyricsDraft(value, durationMs) }))
  const [sync, setSync] = useState(true)
  const previewVisible = useLyricsPreviewVisible()
  const showPreview = sync && previewVisible
  const [follow, setFollow] = useState(false)
  const [wordLayout, setWordLayout] = useState<(typeof wordLayouts)[number]>(wordLayouts[0])
  const stacked = wordLayout.value === 'stacked'
  const [selection, setSelection] = useState<FieldTarget>(lineTarget(0))
  const [caret, setCaret] = useState<LyricCursor>(null)
  const [lineCaret, setLineCaret] = useState<LineCaret | null>(null)
  const [editing, setEditing] = useState(false)
  const [wordTiming, setWordTiming] = useState(false)
  const [done, setDone] = useState(false)
  const [cursor, setCursor] = useState(0)
  const loaded = usePreview((state) => state.selection?.source === 'lyrics' && state.selection.trackId === trackId)
  const seek = loaded ? seekPreview : setCursor
  const playback = { track, cursor, loaded, seek }
  function setText(source: string) {
    setSnapshot((previous) => {
      if (previous.text === source) return previous
      const next = new LyricsDraft(source, durationMs)
      // Keep unchanged row references when CodeMirror commits a local edit or an undo.
      next.rows.forEach((row, index) => {
        const before = previous.draft.rows[index]
        if (before) next.rows[index] = replaceEqualDeep(before, row)
      })
      return { text: source, draft: next }
    })
  }
  const target = useMemo<FieldTarget>(() => {
    const segment = draft.segment(selection)
    if (!segment) return lineTarget(Math.min(selection.row, draft.rows.length - 1))
    if (selection.word !== null && !segment.part.words[selection.word])
      return { ...selection, word: null, inStack: false }
    return selection.inStack && (!stacked || selection.word === null) ? { ...selection, inStack: false } : selection
  }, [draft, selection, stacked])
  const active = draft.segment(target)
  const [available, setAvailable] = useState({ undo: false, redo: false })

  function documentChanged(source: string) {
    const editor = view.current
    if (!editor) return
    const undo = undoDepth(editor.state) > 0
    const redo = redoDepth(editor.state) > 0
    setAvailable((previous) => (previous.undo === undo && previous.redo === redo ? previous : { undo, redo }))
    // CodeMirror owns the text while typing. Sync needs one snapshot when it becomes visible.
    if (sync) setText(source)
  }

  useEffect(() => beginChapterPreview(trackId, 'lyrics'), [trackId])

  useEffect(() => {
    const editor = view.current
    if (editor && !sync) {
      editor.requestMeasure()
      editor.focus()
    }
  }, [sync])

  function select(next: FieldTarget, edit = false, position: LyricCursor = null, line: LineCaret | null = null) {
    setLineCaret(line)
    setWordTiming(edit && next.word !== null && position !== 'boundary' && !(line && 'words' in line))
    setCaret(position)
    setSelection(next)
    setEditing(edit)
    setDone(false)
  }

  function change(action: (draft: LyricsDraft) => void) {
    const editor = view.current
    if (!editor) return
    const source = editor.state.doc.toString()
    // A blur can commit another edit before React delivers the updated snapshot.
    const next = new LyricsDraft(source === text ? draft : source, durationMs)
    const before = next.serialize()
    action(next)
    const insert = next.serialize()
    if (insert !== before && insert !== source) {
      let from = 0
      while (from < source.length && source[from] === insert[from]) from++
      let suffix = 0
      while (
        suffix < Math.min(source.length, insert.length) - from &&
        source.at(-1 - suffix) === insert.at(-1 - suffix)
      )
        suffix++
      editor.dispatch({
        changes: { from, to: source.length - suffix, insert: insert.slice(from, insert.length - suffix) },
        annotations: isolateHistory.of('full'),
      })
    }
  }

  const getPosition = useCallback(() => editorPosition(trackId, cursor), [trackId, cursor])

  function mark() {
    const ms = getPosition()
    change((next) => {
      const result = next.mark(target, ms, target.continueWords)
      if (!result) return
      // An unsplit line is one segment when reached while marking words.
      const continueWords = result.target.word === null && (target.word !== null || !!target.continueWords)
      select({ ...result.target, continueWords })
      setDone(result.done)
    })
  }

  function history(command: typeof undo) {
    if (!view.current) return
    command(view.current)
    setWordTiming(false)
    setCaret(null)
    setEditing(false)
    setDone(false)
  }

  function finishInput() {
    const element = document.activeElement
    if (element instanceof HTMLInputElement || (element instanceof HTMLElement && element.isContentEditable))
      element.blur()
  }

  function readSource() {
    finishInput()
    return view.current?.state.doc.toString() ?? text
  }

  function close() {
    onClose(readSource())
  }

  function selectVersion(index: number) {
    const next = versionDraft?.versions[index]
    if (!versionDraft || !next || next.key === versionDraft.selected) return
    const source = readSource()
    if (source !== value) versionDraft.update({ ...versionDraft.active, text: source })
    versionDraft.select(next.key)
    setSnapshot({ text: next.text, draft: new LyricsDraft(next.text, durationMs) })
    pendingCaret.current = null
    select(lineTarget(0))
    setAvailable({ undo: false, redo: false })
  }

  function applyLyrics(source: string) {
    const editor = view.current
    if (!editor || editor.state.doc.toString() === source) return
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: source },
      annotations: isolateHistory.of('full'),
      selection: { anchor: 0 },
      scrollIntoView: true,
    })
    select(lineTarget(0))
  }

  const row = draft.rows[target.row]
  const before = target.word === null ? undefined : active?.part.words[target.word - 1]
  const inlineCaret = sync && editing ? lineCaret : null
  const selectedWords = inlineCaret && 'words' in inlineCaret ? inlineCaret : null
  const textCaret = inlineCaret && 'text' in inlineCaret ? inlineCaret : null
  const canSplit = typeof caret === 'number' && !!draft.splitPoint(target, caret, textCaret?.text)
  const splitLine = canSplit ? textCaret : null
  const splitButton = (
    <HintIconButton
      type="button"
      aria-label="Split"
      disabled={!canSplit}
      onMouseDown={(event) => {
        if (splitLine) event.preventDefault()
      }}
      onClick={() => {
        if (typeof caret !== 'number') return
        // Commit the editable line before splitting the updated document.
        splitLine?.editor.blur()
        change((next) => {
          const text = target.inStack ? (next.segment(target)?.text ?? '') : ''
          const offset = caret + text.length - text.trimStart().length
          select({ ...next.split(target, offset), inStack: false }, false, 'boundary')
        })
      }}
    >
      <ScissorsIcon />
    </HintIconButton>
  )
  function join(item: Target, edit = false) {
    change((next) => select(next.join(item), edit))
  }
  const boundary =
    sync && target.word !== null && (wordTiming || caret === 'boundary') && active?.start != null
      ? {
          start: active.start,
          end: active.end,
          onJoin: before ? () => join(target) : undefined,
        }
      : null
  const anchor = selectedWords?.range ?? (boundary ? target.word : target.inStack ? null : (splitLine?.range ?? null))
  function dismissBoundary() {
    if (wordTiming) setWordTiming(false)
    else select({ ...target, word: null })
  }
  const previewProps = { transport: <Transport {...playback} />, clock: getPosition, onApply: applyLyrics }
  const tools = (
    <div className="flex shrink-0 flex-wrap items-center gap-1 px-4 py-3">
      {versionDraft && (
        <VersionPicker
          className="mr-2 w-48"
          versions={versionDraft.versions}
          selected={versionDraft.versions.findIndex((v) => v.key === versionDraft.selected)}
          onSelect={selectVersion}
        />
      )}
      <TabsList aria-label="Lyrics view" className={cn(tabPillListClass, 'mr-2')}>
        <PillTabsTrigger value="sync" activeLayoutId={sync ? 'lyrics-editor-tab' : undefined}>
          Sync
        </PillTabsTrigger>
        <PillTabsTrigger value="text" activeLayoutId={!sync ? 'lyrics-editor-tab' : undefined}>
          Text
        </PillTabsTrigger>
      </TabsList>
      {sync && (
        <Tabs
          value={wordLayout.value}
          onValueChange={(value) => {
            const layout = wordLayouts.find((item) => item.value === value)
            if (!layout) return
            finishInput()
            setWordLayout(layout)
          }}
        >
          <TabsList aria-label="Word layout" className={cn(tabPillListClass, 'mr-2')}>
            {wordLayouts.map(({ value, label, icon: Icon }) => (
              <Hint key={value} label={label}>
                <PillTabsTrigger
                  value={value}
                  aria-label={label}
                  className="size-8 justify-center px-0"
                  activeLayoutId={wordLayout.value === value ? 'lyrics-word-layout' : undefined}
                >
                  <Icon />
                </PillTabsTrigger>
              </Hint>
            ))}
          </TabsList>
        </Tabs>
      )}
      <div className={toolbarGroupClass}>
        <HintIconButton
          type="button"
          className={toolbarIconClass}
          aria-label="Undo"
          keys={undoKeys}
          disabled={!available.undo}
          onClick={() => history(undo)}
        >
          <Undo2Icon />
        </HintIconButton>
        <HintIconButton
          type="button"
          className={toolbarIconClass}
          aria-label="Redo"
          keys={redoKeys}
          disabled={!available.redo}
          onClick={() => history(redo)}
        >
          <Redo2Icon />
        </HintIconButton>
      </div>
      <div className={toolbarGroupClass}>
        {sync && active && row && (
          <Button
            type="button"
            variant="ghost"
            className={toolbarLabelClass}
            disabled={row.startMs === null || !!row.backing}
            onClick={() => change((next) => select(next.addBacking(target.row), true))}
          >
            <MicVocalIcon /> Backing
          </Button>
        )}
        <PreviewSpeed />
        {sync && (
          <label className={cn(toolbarLabelClass, 'cursor-pointer')}>
            <SelectionCheckbox checked={follow} onCheckedChange={(value) => setFollow(value === true)} />
            Follow
          </label>
        )}
      </div>
      <div className="ml-auto flex items-center gap-2">
        <TokenizeDialog
          {...previewProps}
          readSource={readSource}
          duration={durationMs}
        />
        <FindLyricsDialog {...previewProps} track={track} onSeek={seek} />
        {sync && (
          <HintIconButton
            type="button"
            aria-label="Preview"
            aria-pressed={previewVisible}
            variant={previewVisible ? 'secondary' : 'ghost'}
            onClick={() => useLyricsPreviewVisible.setState(!previewVisible)}
          >
            <PanelRightIcon />
          </HintIconButton>
        )}
      </div>
    </div>
  )

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent
        expandable
        className={cn('h-[calc(100dvh-4rem)] w-[calc(100dvw-2rem)]', showPreview ? 'max-w-[108rem]' : 'max-w-6xl')}
        onKeyDown={(event) => {
          if (event.ctrlKey && !event.altKey && !event.metaKey && event.code === `Key${undoKeys[1]}`) {
            if (event.defaultPrevented || event.nativeEvent.isComposing) return
            event.preventDefault()
            // Moving focus commits pending Sync edits before CodeMirror reads the history.
            if (sync) event.currentTarget.focus({ preventScroll: true })
            history(event.shiftKey ? redo : undo)
            return
          }
          if (event.target instanceof HTMLElement && event.target.isContentEditable) {
            // The lyrics panel behind this dialog uses the same keys to seek by line.
            if (!event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) event.stopPropagation()
            return
          }
          if (!sync || event.target instanceof HTMLInputElement || !event.ctrlKey) return
          if (event.code === 'KeyY') {
            event.preventDefault()
            history(redo)
          }
        }}
      >
        <Tabs
          value={sync ? 'sync' : 'text'}
          onValueChange={(tab) => {
            if (sync && stacked) finishInput()
            if (tab === 'sync' && view.current) {
              const source = view.current.state.doc.toString()
              if (text !== source) {
                setText(source)
                select(lineTarget(0))
              }
            }
            setSync(tab === 'sync')
          }}
          className="min-h-0 flex-1 gap-0"
        >
          <DialogHeader heading={label} className="items-center py-4" />
          {tools}
          <div key={versionDraft?.selected} data-lyrics-workspace="" className="relative flex min-h-0 flex-1">
            <TabsContent
              forceMount
              inert={!sync}
              value="sync"
              data-lyrics-sync=""
              className="relative mx-4 mb-1 flex min-w-0 overflow-hidden rounded-lg bg-surface [--mark-height:6rem] data-[state=inactive]:absolute data-[state=inactive]:inset-0 data-[state=inactive]:opacity-0"
            >
              <Popover
                open={anchor !== null}
                onOpenChange={(open) => {
                  if (open) return
                  if (selectedWords || (splitLine && !boundary)) setLineCaret(null)
                  else dismissBoundary()
                }}
              >
                <SyncRows
                  anchor={anchor}
                  stacked={stacked}
                  centerLine={centerLine}
                  pendingCaret={pendingCaret}
                  follow={follow}
                  visible={sync}
                  draft={draft}
                  target={target}
                  trackId={trackId}
                  cursor={cursor}
                  getPosition={getPosition}
                  editing={editing}
                  select={select}
                  caret={caret}
                  onAdd={(index) => change((next) => select(next.insertAfter(index, getPosition()), true))}
                  onJoin={(item) => join(item, true)}
                  onDeleteSelection={(item, selection) => {
                    let offset = 0
                    change((next) => {
                      const result = next.deleteSelection(item, selection)
                      if (!result) return
                      offset = result.offset
                      select(result.target, true, offset)
                    })
                    return offset
                  }}
                  onEditWord={(item, value) => {
                    setEditing(false)
                    if (value && value !== active?.text.trim()) change((next) => next.editWord(item, value))
                  }}
                  onRemove={(item) => change((next) => select(next.remove(item)))}
                  onAdjust={(item, edge, ms) => change((next) => next.adjust(item, edge, ms))}
                  onEdit={(value, segments) => {
                    setEditing(false)
                    if (active && value !== active.part.text) change((next) => next.edit(target, value, segments))
                  }}
                  onReorder={(order, to, passage) => {
                    if (passage) {
                      change((next) => next.reorderWords(passage, order))
                      select({ ...passage, word: to })
                    } else {
                      change((next) => next.reorder(order))
                      select(lineTarget(to))
                    }
                  }}
                />
                {anchor !== null && (
                  <PopoverContent
                    key={caret === 'boundary' ? 'boundary' : 'text'}
                    side="top"
                    align={target.inStack ? 'start' : 'center'}
                    sideOffset={8}
                    hideWhenDetached
                    className="p-1 shadow-lg [&_button]:transition-colors"
                    onOpenAutoFocus={(event) => {
                      if (wordTiming || splitLine || selectedWords) event.preventDefault()
                    }}
                    onInteractOutside={(event) => {
                      if (
                        (event.target instanceof HTMLElement &&
                          (event.target.isContentEditable || event.target.hasAttribute('data-boundary'))) ||
                        (event.target instanceof Element && event.target.closest('[data-mark]'))
                      )
                        event.preventDefault()
                    }}
                    onCloseAutoFocus={(event) => event.preventDefault()}
                  >
                    {selectedWords ? (
                      <JoinButton
                        preserveSelection
                        onJoin={() => {
                          selectedWords.editor.blur()
                          const { first, last } = selectedWords.words
                          change((next) => {
                            pendingCaret.current = 'token'
                            select(next.join({ ...target, word: first + 1 }, last), true)
                          })
                        }}
                      />
                    ) : boundary ? (
                      <BoundaryEditor
                        key={`${target.row}-${target.backing}-${target.word}-${wordTiming}`}
                        {...boundary}
                        splitButton={wordTiming && splitButton}
                        duration={durationMs}
                        getPosition={getPosition}
                        onApply={(edge, ms) => {
                          if (ms !== boundary[edge] || (edge === 'start' && target.word === 0 && active?.part.startMs !== ms)) {
                            change((next) => next.adjust(target, edge, ms))
                          }
                        }}
                      />
                    ) : (
                      splitButton
                    )}
                  </PopoverContent>
                )}
              </Popover>
            </TabsContent>
            {sync && active && row && <MarkButton done={done} onMark={mark} />}
            <TabsContent forceMount value="text" className="flex min-h-0 min-w-0 flex-col data-[state=inactive]:hidden">
              <LrcEditor
                label={label}
                size="large"
                visible={!sync}
                viewRef={view}
                value={text}
                onChange={documentChanged}
              />
            </TabsContent>
            {showPreview && (
              <div className="mr-4 mb-1 flex w-1/4 shrink-0 overflow-hidden rounded-lg bg-surface">
                <LyricsPreview draft={draft} text={text} clock={getPosition} onSeek={seek} />
              </div>
            )}
          </div>
        </Tabs>
        <Transport {...playback} onCenter={sync ? () => centerLine.current?.() : undefined} />
      </DialogContent>
    </Dialog>
  )
}

const rateStep = 0.25
const normalRate = 1
const minRate = 0.25
const maxRate = 2
const widestRateLabel = `×${maxRate - rateStep}`

// Each side gets half the track, even though there are fewer slow speeds.
function rateSpan(direction: number) {
  return direction < 0 ? normalRate - minRate : maxRate - normalRate
}

function PreviewSpeed() {
  const [rate, setRate] = useState(normalRate)
  const offset = rate - normalRate
  const position = 1 + offset / rateSpan(offset)
  const [sliding, setSliding] = useState(false)
  const label = `×${rate}`

  function apply(next: number) {
    if (next === rate || next < minRate || next > maxRate) return
    setRate(next)
    setEditorPreviewRate(next)
  }

  function setPosition(value: number) {
    const delta = value - 1
    const steps = (normalRate + delta * rateSpan(delta) - rate) / rateStep
    // Click the nearest stop, but wait for a full step when dragging in either direction.
    apply(rate + (sliding ? Math.trunc(steps) : Math.round(steps)) * rateStep)
  }

  return (
    <div
      className={cn(toolbarLabelClass, 'grid shrink-0 grid-cols-[max-content_4rem]')}
      onKeyDownCapture={(event) => {
        const { key } = event
        if (key === 'ArrowLeft' || key === 'ArrowDown') apply(rate - rateStep)
        else if (key === 'ArrowRight' || key === 'ArrowUp') apply(rate + rateStep)
        else if (key === 'Home') apply(minRate)
        else if (key === 'End') apply(maxRate)
        else return
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <span aria-hidden className="invisible col-start-1 row-start-1 tabular-nums">{widestRateLabel}</span>
      <PlayerSlider
        aria-label={`Playback speed ${label}`}
        className="col-span-2 col-start-1 row-start-1 h-full [&_[data-slot=slider-range]]:hidden"
        thumbContent={
          <span className="block text-center font-mono text-xs" style={{ width: `${widestRateLabel.length}ch` }}>
            {label}
          </span>
        }
        thumbHint={sliding ? label : null}
        max={2}
        step={0.01}
        value={position}
        applyWhileDragging
        onDraftChange={(draft) => setSliding(draft !== null)}
        onApply={setPosition}
      />
    </div>
  )
}

function TokenizeDialog({
  readSource,
  duration,
  clock,
  transport,
  onApply,
}: {
  readSource: () => string
  duration: Track['durationMs']
  clock: () => number
  transport: ReactNode
  onApply: (source: string) => void
}) {
  const [preview, setPreview] = useState<{ draft: LyricsDraft; result: string | null } | null>(null)
  function openPreview(open: boolean) {
    if (!open) return setPreview(null)
    const draft = new LyricsDraft(readSource(), duration)
    const before = draft.serialize()
    draft.tokenize()
    const after = draft.serialize()
    setPreview({ draft, result: before === after ? null : after })
  }
  return (
    <Dialog open={preview !== null} onOpenChange={openPreview}>
      <DialogTrigger asChild>
        <Button type="button" variant="secondary">
          <WholeWordIcon /> Tokenize
        </Button>
      </DialogTrigger>
      {preview && (
        <DialogContent
          aria-describedby={undefined}
          className={lyricsPreviewDialogClass}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <DialogHeader heading="Tokenize" />
          <TokenPreview draft={preview.draft} clock={clock} />
          {transport}
          <DialogFooter>
            <Button
              type="button"
              variant="light"
              disabled={preview.result === null}
              onClick={() => {
                if (preview.result === null) return
                onApply(preview.result)
                setPreview(null)
              }}
            >
              Apply
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}

function TokenPreview({ draft, clock }: { draft: LyricsDraft; clock: () => number }) {
  const list = useRef<HTMLDivElement>(null)
  const paint = useRef<((ms: number) => void) | null>(null)
  const pausedPosition = usePausedPreviewPosition()
  const lines = useMemo(
    () => draft.rows.flatMap((row, index) => {
      const main = { line: row, end: draft.end(index), backing: false }
      return row.backing ? [main, { line: row.backing, end: row.backing.endMs, backing: true }] : [main]
    }),
    [draft],
  )
  useLayoutEffect(() => {
    const rows = list.current?.children
    if (!rows) return
    const passages = lines.flatMap(({ line, end }, index) => {
      const row = rows[index]
      return row && line.startMs !== null ? [{ start: line.startMs, end, paint: createLyricPainter(row) }] : []
    })
    let active = passages
    let previous = -Infinity
    let next = -Infinity
    paint.current = (ms) => {
      if (ms < previous || ms >= next) {
        next = Infinity
        active = passages.filter(({ start, end, paint }) => {
          if (ms < start) next = Math.min(next, start)
          else if (ms < end) {
            next = Math.min(next, end)
            return true
          }
          if ((previous < end && ms >= end) || (previous >= start && ms < start)) paint(ms)
          return false
        })
      }
      for (const passage of active) passage.paint(ms)
      previous = ms
    }
    return () => {
      paint.current = null
    }
  }, [lines])
  useLayoutEffect(() => {
    let frame = 0
    const tick = () => {
      paint.current?.(clock())
      if (pausedPosition === null) frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [clock, lines, pausedPosition])

  return (
    <div className="mx-4 mt-4 mb-1 flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg bg-surface">
      <div className="px-4 py-3 text-xs font-medium text-muted-foreground">Lyrics</div>
      <ScrollArea className="min-h-0 flex-1">
        <div ref={list}>
          {lines.map(({ line, end, backing }, index) => (
            <div
              key={index}
              className={cn('min-h-12 content-center border-t border-foreground/5 px-4 py-2', backing && 'opacity-75')}
            >
              <div className={cn('font-semibold wrap-anywhere', backing && 'pl-4 text-sm')}>
                <LyricProgress line={line} end={end} showBoundaries />
              </div>
            </div>
          ))}
        </div>
      </ScrollArea>
    </div>
  )
}

type EditorPlayback = Song & {
  cursor: number
  loaded: boolean
  seek: (ms: number) => void
}

function Transport({
  track,
  cursor,
  loaded,
  seek,
  onCenter,
}: EditorPlayback & { onCenter?: (() => void) | undefined }) {
  const { id: trackId, durationMs } = track
  const status = usePreview((state) => state.status)
  function skip(direction: -1 | 1) {
    const position = editorPosition(trackId, cursor)
    seek(Math.min(durationMs, Math.max(0, position + direction * SEEK_STEP_SECONDS * MS_PER_SECOND)))
  }
  function toggle() {
    if (loaded && status !== 'paused') pausePreview()
    else void playLyricsPreview(trackId, cursor)
  }
  useShortcutOverride('togglePlayback', toggle)
  return (
    <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] items-center gap-x-4 gap-y-2 px-6 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <Cover src={track.cover} kind="track" className="size-14 shrink-0" />
        <PlayerTrackText title={track.title} artists={credit(track.artists)} />
      </div>
      <div className="relative flex min-w-0 flex-col items-center gap-2">
        <div data-slot="transport-controls" className="flex items-center">
          <HintIconButton
            type="button"
            aria-label={`Back ${SEEK_STEP_SECONDS} seconds`}
            disabled={durationMs === 0}
            onClick={() => skip(-1)}
          >
            <StepBackIcon />
          </HintIconButton>
          <HintIconButton
            type="button"
            variant="light"
            aria-label={loaded && status !== 'paused' ? 'Pause' : 'Play'}
            onClick={toggle}
          >
            <PreviewIcon status={loaded ? status : 'paused'} />
          </HintIconButton>
          <HintIconButton
            type="button"
            aria-label={`Forward ${SEEK_STEP_SECONDS} seconds`}
            disabled={durationMs === 0}
            onClick={() => skip(1)}
          >
            <StepForwardIcon />
          </HintIconButton>
        </div>
        {onCenter && (
          <HintIconButton
            type="button"
            className="absolute top-0 right-15 hover:bg-foreground/10"
            aria-label="Center current line"
            onClick={onCenter}
          >
            <LocateFixedIcon />
          </HintIconButton>
        )}
        <EditorSeekBar track={track} loaded={loaded} cursor={cursor} seek={seek} />
      </div>
      <div className="justify-self-end">
        <VolumeControl showShortcut={false} />
      </div>
    </div>
  )
}

function EditorSeekBar({ track, loaded, cursor, seek }: EditorPlayback) {
  const position = usePreview((state) => (loaded ? Math.round(state.positionMs) : cursor))
  return (
    <SeekBar
      aria-label="Preview position"
      durationMs={track.durationMs}
      step={STEP_MS}
      formatPosition={formatTime}
      positionMs={position}
      onSeek={seek}
    />
  )
}

function MarkButton({ done, onMark }: { done: boolean; onMark: () => void }) {
  const loading = usePreview((state) => state.status === 'loading')
  const disabled = done || loading
  const button = useRef<HTMLButtonElement>(null)
  // A :has() on the entire Sync tab invalidates every row as the virtual list scrolls.
  useLayoutEffect(() => {
    const mark = button.current
    const sync = mark?.closest('[data-lyrics-workspace]')?.querySelector('[data-lyrics-sync]')
    if (!mark || !sync || disabled) return
    const show = () => sync.setAttribute('data-mark-hover', '')
    const hide = () => sync.removeAttribute('data-mark-hover')
    if (mark.matches(':hover')) show()
    mark.addEventListener('mouseenter', show)
    mark.addEventListener('mouseleave', hide)
    return () => {
      mark.removeEventListener('mouseenter', show)
      mark.removeEventListener('mouseleave', hide)
      hide()
    }
  }, [disabled])
  return (
    <div className="pointer-events-none absolute inset-x-4 bottom-1 z-10 overflow-hidden rounded-b-lg">
      <Halftone isolated className="z-0 text-card" />
      <div className="relative z-10 flex w-full justify-center bg-card/50 py-4">
        <HintIconButton
          type="button"
          size="icon"
          variant="default"
          className="pointer-events-auto size-10"
          aria-label="Mark"
          ref={button}
          data-mark=""
          disabled={disabled}
          onClick={onMark}
        >
          <CircleDotIcon className="size-5" />
        </HintIconButton>
      </div>
    </div>
  )
}

function JoinButton({ onJoin, preserveSelection }: { onJoin: () => void; preserveSelection?: boolean }) {
  return (
    <HintIconButton
      type="button"
      aria-label="Join"
      onMouseDown={(event) => {
        if (preserveSelection) event.preventDefault()
      }}
      onClick={onJoin}
    >
      <BlendIcon />
    </HintIconButton>
  )
}

function BoundaryEditor({
  start,
  splitButton,
  onJoin,
  end,
  duration,
  getPosition,
  onApply,
}: {
  start: number
  splitButton: ReactNode
  onJoin: (() => void) | undefined
  end: number
  duration: number
  getPosition: () => number
  onApply: ApplyTime
}) {
  const joinButton = onJoin && <JoinButton onJoin={onJoin} />
  if (!splitButton) return joinButton
  return (
    <div className="flex items-center gap-1">
      {splitButton}
      {joinButton}
      <div className="w-88">
        <TimeControl getPosition={getPosition} duration={duration} value={start} end={end} apply={onApply} />
      </div>
    </div>
  )
}

type Edge = 'start' | 'end'
type ApplyTime = (edge: Edge, ms: number) => void
const timeGrid = 'grid grid-cols-2 gap-(--time-gap) [--time-gap:2px]'
const timePadding = { start: 'pr-2 pl-23', end: 'pr-23 pl-2' }
const emptyTime = '--:--.---'

function TimeControl({
  getPosition,
  wordRow,
  value,
  end,
  duration,
  apply,
  onFocus,
}: {
  getPosition: () => number
  wordRow?: boolean
  value: number | null
  end: number | null
  duration: number
  apply: ApplyTime
  onFocus?: () => void
}) {
  const startRef = useRef<HTMLInputElement>(null)
  const endRef = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState<{ edge: Edge; text: string } | null>(null)
  const [shift, setShift] = useState(false)
  const hover = useRef<AbortController | null>(null)
  useEffect(() => () => hover.current?.abort(), [])

  function watchShift(event: ReactPointerEvent<HTMLDivElement>) {
    setShift(event.shiftKey)
    if (hover.current) return
    hover.current = new AbortController()
    const options = { capture: true, signal: hover.current.signal }
    const syncShift = (key: KeyboardEvent) => {
      if (key.key === 'Shift') setShift(key.shiftKey)
    }
    window.addEventListener('keydown', syncShift, options)
    window.addEventListener('keyup', syncShift, options)
    window.addEventListener('blur', () => setShift(false), options)
  }

  function step(input: HTMLInputElement, edge: Edge, direction: 1 | -1, amount: number = STEP_MS) {
    const ms = parseTime(input.value.trim())
    if (ms === null) return
    setTime(input, edge, ms + direction * amount)
  }

  function setTime(input: HTMLInputElement, edge: Edge, ms: number) {
    setDraft(null)
    apply(edge, ms)
    requestAnimationFrame(() => {
      if (document.activeElement === input) input.select()
    })
  }

  const wheel = useEffectEvent((event: WheelEvent) => {
    const input = document.activeElement
    if (!(input instanceof HTMLInputElement) || (input !== startRef.current && input !== endRef.current)) return
    if (value === null || event.ctrlKey || !event.deltaY) return
    event.preventDefault()
    step(input, input === startRef.current ? 'start' : 'end', event.deltaY < 0 ? 1 : -1)
  })
  useEffect(() => {
    const wrapper = startRef.current?.parentElement
    if (!wrapper) return
    const handle = (event: WheelEvent) => wheel(event)
    const listen = () => wrapper.addEventListener('wheel', handle, { passive: false })
    const stop = () => wrapper.removeEventListener('wheel', handle)
    if (wrapper.contains(document.activeElement)) listen()
    wrapper.addEventListener('focusin', listen)
    wrapper.addEventListener('focusout', stop)
    return () => {
      stop()
      wrapper.removeEventListener('focusin', listen)
      wrapper.removeEventListener('focusout', stop)
    }
  }, [])

  const percent = (ms: number) => Math.min(100, (ms / Math.max(1, duration)) * 100)
  const left = percent(value ?? 0)
  const right = percent(end ?? 0)
  function buttons(edge: Edge) {
    const control = (direction: -1 | 0 | 1) => {
      const snap = direction === 0
      const Icon = snap ? LocateFixedIcon : direction < 0 ? MinusIcon : PlusIcon
      const label = snap
        ? `Set ${edge} to playback position`
        : `Move ${edge} ${stepMs(shift)} ms ${direction < 0 ? 'earlier' : 'later'}`
      return (
        <HintIconButton
          type="button"
          size="icon-sm"
          className={cn('size-7 rounded-sm hover:bg-foreground/10', snap && (edge === 'start' ? 'ml-1' : 'mr-1'))}
          aria-label={label}
          disabled={value === null && (!snap || edge === 'end')}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            const input = edge === 'start' ? startRef.current : endRef.current
            if (!input) return
            input.focus()
            if (direction === 0) setTime(input, edge, getPosition())
            else step(input, edge, direction, stepMs(event.shiftKey))
          }}
        >
          <Icon className={snap ? 'size-4' : 'size-5'} />
        </HintIconButton>
      )
    }
    return (
      <div className={cn('absolute inset-y-0 flex items-center', edge === 'start' ? 'left-1' : 'right-1')}>
        {edge === 'end' && control(0)}
        {control(-1)}
        {control(1)}
        {edge === 'start' && control(0)}
      </div>
    )
  }

  function field(edge: Edge) {
    const start = edge === 'start'
    const time = start ? value : end
    return (
      <Input
        ref={start ? startRef : endRef}
        aria-label={start ? 'Start' : 'End'}
        className={cn(
          'h-9 rounded-xs bg-no-repeat bg-origin-border text-center font-mono text-xs tabular-nums',
          timePadding[edge],
          !wordRow && (start ? 'rounded-l-md' : 'rounded-r-md'),
          wordRow &&
            (start
              ? 'group-first/word:rounded-tl-md group-last/word:rounded-bl-md'
              : 'group-first/word:rounded-tr-md group-last/word:rounded-br-md'),
        )}
        style={{
          backgroundSize: 'calc(200% + var(--time-gap)) 100%',
          backgroundPosition: start ? 'left' : 'right',
          backgroundImage: `linear-gradient(to right, transparent ${left}%, color-mix(in oklab, var(--foreground) 12%, transparent) ${left}% ${right}%, transparent ${right}%)`,
        }}
        value={draft?.edge === edge ? draft.text : time == null ? emptyTime : formatTime(time)}
        onFocus={onFocus}
        onClick={(event) => {
          const input = event.currentTarget
          if (input.selectionStart === input.selectionEnd) input.select()
        }}
        onChange={(event) => setDraft({ edge, text: event.currentTarget.value })}
        onBlur={() => {
          if (draft?.edge !== edge) return
          setDraft(null)
          const next = parseTime(draft.text.trim())
          if (next !== null && next !== time) apply(edge, next)
        }}
        onKeyDown={(event) => {
          const input = event.currentTarget
          if (event.key === 'Enter') input.blur()
          if (event.ctrlKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault()
            event.stopPropagation()
            step(input, edge, event.key === 'ArrowUp' ? 1 : -1)
          }
        }}
      />
    )
  }

  return (
    <div
      className={cn(
        'relative min-w-0 bg-surface ring-1 ring-surface',
        timeGrid,
        wordRow ? 'group-first/word:rounded-t-md group-last/word:rounded-b-md' : 'rounded-md',
      )}
      onPointerEnter={watchShift}
      onPointerLeave={() => {
        hover.current?.abort()
        hover.current = null
        setShift(false)
      }}
      onKeyDownCapture={(event) => setShift(event.shiftKey)}
      onKeyUpCapture={(event) => setShift(event.shiftKey)}
    >
      {field('start')}
      {field('end')}
      {buttons('start')}
      {buttons('end')}
    </div>
  )
}

const lineHeight = 48
const wordRowHeight = 36 + 2
const columns = 'grid grid-cols-[minmax(0,1fr)_minmax(22rem,42%)_2rem] items-center gap-2 pr-3'
const revealAction =
  'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100'
const revealDisabledAction = 'disabled:opacity-0 group-hover:disabled:opacity-50'
const dragHandleClass =
  'flex h-12 w-8 shrink-0 items-center justify-center text-subtle-foreground enabled:cursor-grab enabled:touch-none enabled:hover:text-foreground enabled:active:cursor-grabbing'

function lyricPart(node: Node) {
  return (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[data-part]')
}

function readSegments(element: HTMLElement) {
  const segments = ['']
  for (const node of element.childNodes) {
    if (node instanceof HTMLElement && node.hasAttribute('data-boundary')) segments.push('')
    else segments[segments.length - 1] += (node.textContent ?? '').replace(/\r?\n/g, ' ')
  }
  return segments
}

/** Use the ordered DOM range so dragging in either direction selects the same tokens. */
function selectedTokens(element: HTMLElement, selection: Selection | null) {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  if (!element.contains(range.commonAncestorContainer)) return null
  const before = document.createRange()
  before.selectNodeContents(element)
  before.setEnd(range.startContainer, range.startOffset)
  const start = before.toString().length
  const end = start + range.toString().length
  let first = -1
  let from = 0
  let offset = 0
  for (const [index, text] of readSegments(element).entries()) {
    const until = offset + text.length
    if (first < 0 && start < until) {
      first = index
      from = start - offset
    }
    if (end <= until) {
      if (first < 0 || first === index) return null
      return { range: range.cloneRange(), words: { first, last: index, from, to: end - offset } }
    }
    offset = until
  }
  return null
}

/** Only arrow navigation may skip real spaces next to a timing boundary. */
function adjacentBoundary(editor: HTMLDivElement, forward: boolean, skipSpaces: boolean) {
  const selection = window.getSelection()
  const node = selection?.focusNode
  if (!selection?.isCollapsed || !node || !editor.contains(node)) return null
  const part = lyricPart(node)
  if (!part && node !== editor) return null
  const boundary = part
    ? forward
      ? part.nextSibling
      : part.previousSibling
    : editor.childNodes[selection.focusOffset - (forward ? 0 : 1)]
  if (!(boundary instanceof HTMLElement) || !boundary.hasAttribute('data-boundary')) return null
  if (part) {
    const remaining = document.createRange()
    remaining.selectNodeContents(part)
    if (forward) remaining.setStart(node, selection.focusOffset)
    else remaining.setEnd(node, selection.focusOffset)
    const text = remaining.toString()
    if (skipSpaces ? text.trim() : text) return null
  }
  return boundary
}

function crossBoundary(editor: HTMLDivElement, forward: boolean) {
  const boundary = adjacentBoundary(editor, forward, true)
  if (!boundary) return false
  const next = forward ? boundary.nextSibling : boundary.previousSibling
  if (!(next instanceof HTMLElement) || !next.hasAttribute('data-part')) return false

  const text = forward ? next.firstChild : next.lastChild
  if (!(text instanceof Text)) return false
  const offset = forward ? text.length - text.data.trimStart().length : text.data.trimEnd().length
  window.getSelection()?.collapse(text, offset)
  return true
}

type SyncRowsProps = {
  stacked: boolean
  anchor: Target['word'] | Range
  centerLine: RefObject<(() => void) | null>
  pendingCaret: RefObject<PendingCaret>
  follow: boolean
  visible: boolean
  draft: LyricsDraft
  trackId: Track['id']
  cursor: number
  getPosition: () => number
  target: FieldTarget
  editing: boolean
  select: (target: FieldTarget, edit?: boolean, position?: LyricCursor, line?: LineCaret | null) => void
  caret: LyricCursor
  onAdd: (index: number) => void
  onJoin: (item: Target) => void
  onDeleteSelection: (item: Target, selection: WordSelection) => number
  onEditWord: (item: Target, value: string) => void
  onRemove: (target: Target) => void
  onAdjust: (target: Target, edge: Edge, ms: number) => void
  onEdit: (text: string, segments: string[]) => void
  onReorder: (order: number[], to: number, passage?: Target) => void
}

type RowActions = Pick<
  SyncRowsProps,
  'select' | 'getPosition' | 'onAdd' | 'onRemove' | 'onEdit' | 'onAdjust' | 'onEditWord'
> & {
  fieldKey: (event: ReactKeyboardEvent<HTMLElement>, from: Target) => void
  backspace: (event: ReactKeyboardEvent<HTMLDivElement>, item: Target) => void
  startDrag: (event: ReactPointerEvent<HTMLButtonElement>, from: number, passage?: Target) => void
}

function SyncRows({
  stacked,
  anchor,
  centerLine,
  pendingCaret,
  follow: followEnabled,
  visible,
  draft,
  trackId,
  cursor,
  target,
  editing,
  caret,
  onReorder,
  ...callbacks
}: SyncRowsProps) {
  // The virtualizer changes in place, so read its visible range on every scroll render.
  'use no memo'
  const viewport = useRef<HTMLDivElement>(null)
  const [dragged, setDragged] = useState<number | null>(null)
  const [measuredStacked, setMeasuredStacked] = useState(stacked)
  const extractor = useMemo(
    () => (range: Parameters<typeof defaultRangeExtractor>[0]) => {
      const indices = defaultRangeExtractor(range)
      // Keep focus and pointer capture even when the row leaves the viewport.
      for (const index of [target.row, dragged]) {
        if (index !== null && index >= 0 && index < range.count && !indices.includes(index)) indices.push(index)
      }
      return indices.sort((a, b) => a - b)
    },
    [target.row, dragged],
  )
  const virtual = useVirtualizer<HTMLDivElement, HTMLLIElement>({
    count: draft.rows.length,
    getScrollElement: () => viewport.current,
    estimateSize: (index) => {
      const row = draft.rows[index]
      const words = stacked && row ? row.words.length + (row.backing?.words.length ?? 0) : 0
      return 1 + lineHeight * (row?.backing ? 2 : 1) + wordRowHeight * words
    },
    overscan: measuredStacked ? 1 : 3,
    rangeExtractor: extractor,
    useFlushSync: false,
    directDomUpdates: true,
    directDomUpdatesMode: 'position',
  })
  const items = virtual.getVirtualItems()
  const editor = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (measuredStacked === stacked) return
    // Recalculate the visible range before mounting word controls for the much taller rows.
    virtual.measure()
    setMeasuredStacked(stacked)
  }, [measuredStacked, stacked, virtual])
  const revealOnFocus = useRef(false)
  function backspace(event: ReactKeyboardEvent<HTMLDivElement>, item: Target) {
    const element = event.currentTarget
    const selected = selectedTokens(element, window.getSelection())
    if (selected) {
      event.preventDefault()
      element.blur()
      pendingCaret.current = callbacks.onDeleteSelection(item, selected.words)
      return
    }
    const boundary = adjacentBoundary(element, false, false)
    if (!boundary) return
    event.preventDefault()
    const word = Number(boundary.dataset['boundary'])
    pendingCaret.current = boundary.previousSibling?.textContent?.length ?? 0
    element.blur()
    callbacks.onJoin({ ...item, word })
  }

  function adjacentField(from: Target, backwards: boolean): Target | null {
    const word = from.word ?? -1
    const count = stacked ? (draft.segment(from)?.part.words.length ?? 0) : 0
    if (backwards && word >= 0) return { ...from, word: word === 0 ? null : word - 1 }
    if (!backwards && word + 1 < count) return { ...from, word: word + 1 }
    const sameRow = backwards ? from.backing : !from.backing && !!draft.rows[from.row]?.backing
    const index = sameRow ? from.row : from.row + (backwards ? -1 : 1)
    if (index < 0) return null
    const backing = backwards ? !sameRow && !!draft.rows[index]?.backing : sameRow
    const destination = { ...lineTarget(index), backing }
    const length = backwards && stacked && draft.segment(destination)?.part.words.length
    return length ? { ...destination, word: length - 1 } : destination
  }

  function fieldKey(event: ReactKeyboardEvent<HTMLElement>, from: Target) {
    if (event.key === 'Enter') {
      event.preventDefault()
      event.currentTarget.blur()
      return
    }
    if (event.key !== 'Tab' || event.ctrlKey || event.altKey || event.metaKey) return
    event.preventDefault()
    event.stopPropagation()
    const destination = adjacentField(from, event.shiftKey)
    if (!destination) return
    event.currentTarget.blur()
    revealOnFocus.current = true
    if (destination.row === draft.rows.length) {
      callbacks.onAdd(from.row)
      return
    }
    callbacks.select({ ...destination, inStack: destination.word !== null }, true)
  }

  useLayoutEffect(() => {
    const element = editor.current
    if (!editing || !element || (document.activeElement === element && pendingCaret.current === null)) return
    element.focus({ preventScroll: true })
    if (revealOnFocus.current) {
      revealOnFocus.current = false
      element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    const selection = window.getSelection()
    const offset = pendingCaret.current
    pendingCaret.current = null
    if (!selection) return
    if (offset !== null) {
      const text = element.querySelector(`[data-part="${target.word ?? 0}"]`)?.firstChild
      if (text instanceof Text) {
        if (offset === 'token') {
          const start = text.length - text.data.trimStart().length
          selection.setBaseAndExtent(text, start, text, text.data.trimEnd().length)
        } else {
          selection.collapse(text, Math.min(offset, text.length))
        }
        return
      }
    }
    const range = document.createRange()
    range.selectNodeContents(element)
    range.collapse(false)
    selection.removeAllRanges()
    selection.addRange(range)
  }, [editing, target, items.length > 0, pendingCaret])
  const readCaret = useEffectEvent(() => {
    const element = editor.current
    const selection = window.getSelection()
    if (!element || document.activeElement !== element || !selection?.focusNode) return
    const node = selection.focusNode
    if (!element.contains(node)) return
    const part = lyricPart(node)
    const segment = draft.segment(target)
    const words = segment?.part.words.length
    const word = target.inStack ? target.word : part && words ? Number(part.dataset['part']) : null
    const selected = words && !target.inStack ? selectedTokens(element, selection) : null
    if (selected) {
      callbacks.select({ ...target, word }, true, null, { ...selected, editor: element })
      return
    }
    const range = document.createRange()
    range.selectNodeContents(target.inStack || word === null ? element : (part ?? element))
    range.setEnd(node, selection.focusOffset)
    const text = element.textContent ?? ''
    const offset = range.toString().length
    const leading = target.inStack ? text.length - text.trimStart().length : 0
    const position = selection.isCollapsed ? Math.max(0, offset - leading) : null
    if (selection.isCollapsed && target.word === word && position === caret && !target.inStack) return
    const line =
      (!words || target.inStack) && position !== null
        ? { range: selection.getRangeAt(0).cloneRange(), text: target.inStack ? text.trim() : text, editor: element }
        : null
    callbacks.select({ ...target, word }, true, position, line)
  })
  useEffect(() => {
    if (!visible || !editing) return
    const update = () => readCaret()
    update()
    document.addEventListener('selectionchange', update)
    return () => document.removeEventListener('selectionchange', update)
  }, [visible, editing])

  const drag = useRef<AbortController | null>(null)
  useEffect(() => () => drag.current?.abort(), [draft, stacked])

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>, from: number, passage?: Target) {
    const scroll = viewport.current
    if (!scroll || !event.isPrimary || event.button !== 0 || drag.current) return
    const handle: HTMLButtonElement = event.currentTarget
    const pointer = event.pointerId
    const startY = event.clientY
    const top = scroll.scrollTop
    scroll.scrollTo({ top, behavior: 'instant' })
    const stack = passage ? handle.closest<HTMLElement>('[data-word-stack]') : null
    if (passage && !stack) return
    const elements = stack
      ? new Map(
          Array.from(
            stack.querySelectorAll<HTMLElement>('[data-word-row]'),
            (element, index) => [index, element] as const,
          ),
        )
      : virtual.elementsCache
    const moving = elements.get(from)
    if (!moving) return
    const height = moving.offsetHeight
    const origin = moving.offsetTop
    const stackLimit = stack ? stack.offsetHeight - height - origin : null
    setDragged(passage?.row ?? from)
    let to = from
    let y = startY
    let frame = 0
    const controller = new AbortController()
    const { signal } = controller
    drag.current = controller
    handle.setPointerCapture(pointer)
    moving.dataset['dragging'] = ''

    function paint() {
      frame = 0
      if (!scroll || !moving) return
      const distance = y - startY + scroll.scrollTop - top
      const delta = stackLimit === null ? distance : Math.max(-origin, Math.min(distance, stackLimit))
      moving.style.translate = `0 ${delta}px`
      if (stack) {
        to = Math.max(0, Math.min(elements.size - 1, from + Math.round(delta / height)))
      } else {
        const edge = origin + delta + (delta > 0 ? height : 0)
        const row = virtual.getVirtualItemForOffset(Math.max(0, edge))
        if (!row) return
        const after = edge >= row.start + row.size / 2
        to = delta > 0 ? Math.max(from, row.index - Number(!after)) : Math.min(from, row.index + Number(after))
      }
      for (const [index, element] of elements) {
        if (typeof index !== 'number' || index === from) continue
        const shifted = index < from ? index >= to : index <= to
        const translate = shifted ? `0 ${index < from ? height : -height}px` : ''
        if (element.style.translate !== translate) element.style.translate = translate
      }
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(paint)
    }

    signal.addEventListener('abort', () => {
      cancelAnimationFrame(frame)
      delete moving.dataset['dragging']
      for (const row of elements.values()) row.style.removeProperty('translate')
      setDragged(null)
      drag.current = null
    })
    scroll.addEventListener('scroll', schedule, { signal })
    handle.addEventListener(
      'pointermove',
      (move) => {
        if (move.pointerId !== pointer) return
        y = move.clientY
        schedule()
      },
      { signal },
    )
    handle.addEventListener('lostpointercapture', () => controller.abort(), { signal })
    handle.addEventListener('pointercancel', () => controller.abort(), { signal })
    handle.addEventListener(
      'pointerup',
      (up) => {
        if (up.pointerId !== pointer) return
        y = up.clientY
        cancelAnimationFrame(frame)
        paint()
        controller.abort()
        if (to === from) return
        const order = Array.from({ length: stack ? elements.size : draft.rows.length }, (_, index) => index)
        order.splice(from, 1)
        order.splice(to, 0, from)
        onReorder(order, to, passage)
      },
      { signal },
    )
  }
  const actions = useRef<RowActions>({ ...callbacks, fieldKey, backspace, startDrag })
  useLayoutEffect(() => {
    actions.current = { ...callbacks, fieldKey, backspace, startDrag }
  })

  const pausedPosition = usePausedPreviewPosition(visible)
  const follow = followEnabled && visible && pausedPosition === null
  const active = useRef(-1)
  const timed = useMemo(
    () => draft.rows.flatMap((row, index) => (row.startMs === null ? [] : [{ index, start: row.startMs }])),
    [draft],
  )
  const centerRow = useCallback(
    (index: number, behavior: 'smooth' | 'instant' = 'smooth') => {
      if (index >= 0) virtual.scrollToIndex(index, { align: 'center', behavior })
    },
    [virtual],
  )
  useImperativeHandle(centerLine, () => () => centerRow(active.current), [centerRow])

  const resumeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  function holdFollow() {
    if (!follow) return
    if (resumeTimer.current !== null) clearTimeout(resumeTimer.current)
    resumeTimer.current = setTimeout(() => {
      resumeTimer.current = null
      centerRow(active.current)
    }, USER_SCROLL_HOLD_MS)
  }
  function holdScrollbar(event: ReactPointerEvent<HTMLDivElement>) {
    if (
      follow &&
      event.buttons &&
      event.target instanceof Element &&
      event.target.closest('[data-slot="scroll-area-scrollbar"]')
    ) {
      holdFollow()
    }
  }
  useEffect(() => {
    return () => {
      if (resumeTimer.current !== null) clearTimeout(resumeTimer.current)
      resumeTimer.current = null
    }
  }, [follow, visible])

  const previousLayout = useRef(measuredStacked)
  const following = useRef(false)
  useLayoutEffect(() => {
    const switched = previousLayout.current !== measuredStacked
    const started = !following.current && follow && visible
    previousLayout.current = measuredStacked
    following.current = follow && visible
    if (!visible || (!switched && !started)) return
    const ms = editorPosition(trackId, cursor)
    const current = timed.findLast((line) => line.start <= ms)
    if (current) centerRow(current.index, switched ? 'instant' : 'smooth')
  }, [measuredStacked, follow, visible, trackId, cursor, timed, centerRow])

  function showPhase(index: number) {
    for (const [at, element] of virtual.elementsCache) {
      if (typeof at !== 'number') continue
      const phase = at === index ? 'current' : at < index ? 'past' : 'future'
      if (element.dataset['phase'] !== phase) element.dataset['phase'] = phase
    }
  }

  const painter = useRef<ReturnType<typeof createRowPainter> | null>(null)
  function paintRow(index: number, ms: number) {
    const row = virtual.elementsCache.get(index)
    if (!row) {
      painter.current = null
      return
    }
    if (!painter.current || painter.current.row !== row) {
      const start = draft.rows[index]?.startMs
      if (start == null) return
      painter.current = createRowPainter(row, start, draft.end(index))
    }
    painter.current.paint(ms)
  }

  // Newly mounted rows also need the paused frame when scrolling by hand.
  useLayoutEffect(() => {
    painter.current = null
    if (!visible) return
    showPhase(active.current)
    paintRow(active.current, editorPosition(trackId, cursor))
  }, [items, visible, trackId, cursor, draft, target, editing, measuredStacked])

  useEffect(() => {
    if (!visible) return
    let frame = 0
    let at = -1
    const tick = () => {
      const ms = editorPosition(trackId, cursor)
      if (ms < (timed[at]?.start ?? 0) || ms >= (timed[at + 1]?.start ?? Infinity)) {
        at = timed.findLastIndex((line) => line.start <= ms)
      }
      const index = timed[at]?.index ?? -1
      if (active.current !== index) {
        active.current = index
        showPhase(index)
        if (follow && resumeTimer.current === null) centerRow(index)
      }
      paintRow(index, ms)
      if (pausedPosition === null) frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [visible, virtual, timed, trackId, cursor, pausedPosition, follow, centerRow])

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className={cn(columns, 'py-3 pl-28 text-left text-xs font-medium text-muted-foreground')}>
        <span className="pl-1">Lyrics</span>
        <div className={cn(timeGrid, 'font-mono')}>
          <div className={timePadding.start}>
            <span className="mx-auto block w-[9ch]">Start</span>
          </div>
          <div className={timePadding.end}>
            <span className="mx-auto block w-[9ch]">End</span>
          </div>
        </div>
      </div>
      <ScrollArea
        viewportRef={viewport}
        className="min-h-0 flex-1"
        viewportClassName="scroll-pb-(--mark-height) [overflow-anchor:none]"
        onWheel={(event) => {
          if (!event.defaultPrevented && event.deltaY) holdFollow()
        }}
        onTouchMove={holdFollow}
        onPointerDownCapture={holdScrollbar}
        onPointerMoveCapture={holdScrollbar}
      >
        <ul ref={virtual.containerRef} className="relative mb-(--mark-height)">
          {items.map(({ index, key }) => (
            <SyncRow
              key={key}
              stacked={measuredStacked}
              anchor={target.row === index ? anchor : null}
              index={index}
              measure={virtual.measureElement}
              row={draft.rows[index]}
              endMs={draft.end(index)}
              duration={draft.duration}
              last={index === draft.rows.length - 1}
              trackId={trackId}
              editor={editor}
              actions={actions}
              target={target.row === index ? target : null}
              editing={target.row === index && editing}
              caret={target.row === index ? caret : null}
            />
          ))}
        </ul>
      </ScrollArea>
    </div>
  )
}

function createRowPainter(row: HTMLLIElement, start: number, end: number) {
  const fill = row.querySelector<HTMLElement>('[data-line-fill]')
  const words = createLyricPainter(row)
  const fadeFraction = 0.1
  let lastEdge = -1
  return {
    row,
    paint(ms: number) {
      if (fill) {
        const progress = lyricProgress(ms, start, end)
        fill.style.transform = `translateX(${(progress - 1) * 100}%)`
        const edge = easeInOut(Math.min(1, Math.min(progress, 1 - progress) / fadeFraction))
        if (edge !== lastEdge) {
          fill.style.setProperty('--line-edge', String(edge))
          lastEdge = edge
        }
      }
      words(ms)
    },
  }
}

/** Keep the moving anchor outside the editable text so it can't affect the caret or saved lyrics. */
function LyricAnchor({
  editor,
  anchor,
  boundary,
}: {
  editor: RefObject<HTMLDivElement | null>
  anchor: NonNullable<SyncRowsProps['anchor']>
  boundary: boolean
}) {
  const anchorRef = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const line = editor.current
    const parent = line?.parentElement
    const marker = anchorRef.current
    if (!line || !parent || !marker) return
    const measure = () => {
      const field = line.getBoundingClientRect()
      let left = field.left
      if (!line.hasAttribute('data-word-field')) {
        const part =
          typeof anchor === 'number'
            ? line.querySelector<HTMLElement>(`[data-${boundary ? 'boundary' : 'part'}="${anchor}"]`)
            : anchor
        if (!part) return
        const box = part.getBoundingClientRect()
        left = box.left + box.width / 2
      }
      const origin = parent.getBoundingClientRect()
      // Move the existing anchor before the popover measures the new content in this layout pass.
      marker.style.left = `${left - origin.left}px`
      marker.style.top = `${field.top - origin.top}px`
      marker.style.height = `${field.height}px`
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(line)
    line.addEventListener('input', measure)
    line.addEventListener('scroll', measure)
    return () => {
      observer.disconnect()
      line.removeEventListener('input', measure)
      line.removeEventListener('scroll', measure)
    }
  }, [editor, anchor, boundary])

  return (
    <PopoverAnchor asChild>
      <span ref={anchorRef} aria-hidden className="pointer-events-none absolute w-px -translate-x-1/2" />
    </PopoverAnchor>
  )
}

function playFrom(trackId: Track['id'], startMs: number) {
  const { selection } = usePreview.getState()
  if (selection?.source === 'lyrics' && selection.trackId === trackId) seekPreview(startMs)
  void playLyricsPreview(trackId, startMs)
}

function focusLyricField(event: ReactMouseEvent<HTMLDivElement>) {
  if (event.button !== 0 || !(event.target instanceof HTMLElement) || !event.target.isContentEditable) return
  // Focus before the popover closes, leaving native caret placement and drag selection intact.
  if (document.activeElement !== event.currentTarget) event.currentTarget.focus({ preventScroll: true })
}

function lyricFieldClass(highlight: boolean, timed: boolean, backing: boolean) {
  return cn(
    'min-h-9 min-w-0 flex-1 cursor-text content-center text-left text-base font-semibold wrap-anywhere caret-primary outline-none select-text',
    'rounded-md px-1',
    highlight ? 'bg-foreground/15' : 'hover:bg-foreground/5',
    timed &&
      'transition-opacity group-data-[phase=future]:opacity-35 group-data-[phase=future]:[--unsung:var(--foreground)] group-data-[phase=past]:opacity-65 group-data-[phase=past]:[--unsung:var(--foreground)]',
    backing && 'text-sm opacity-75',
  )
}

// Pass coordinates separately so moving the caret doesn't rebuild six tooltips per word.
const RowTimeControl = memo(function RowTimeControl({
  row,
  backing,
  word,
  actions,
  ...times
}: Target & Pick<ComponentProps<typeof TimeControl>, 'value' | 'end' | 'duration'> & { actions: RefObject<RowActions> }) {
  const item = { row, backing, word }
  return (
    <TimeControl
      {...times}
      wordRow={word !== null}
      getPosition={() => actions.current.getPosition()}
      onFocus={() => actions.current.select(item)}
      apply={(edge, ms) => actions.current.onAdjust(item, edge, ms)}
    />
  )
})

function WordStack({
  passage,
  words,
  selected,
  markWord,
  end,
  duration,
  trackId,
  actions,
  editor,
  anchor,
  editing,
}: {
  passage: Target
  words: LyricsDraft['rows'][number]['words']
  selected: Target['word']
  markWord: Target['word']
  end: number
  duration: number
  trackId: Track['id']
  actions: RefObject<RowActions>
  editor: RefObject<HTMLDivElement | null>
  anchor: SyncRowsProps['anchor']
  editing: boolean
}) {
  const [revisions, setRevisions] = useState<Record<number, number>>({})
  return (
    <div data-word-stack="" className="relative">
      {words.map(({ text, startMs }, index) => {
        const item = { ...passage, word: index }
        const focused = selected === index
        const value = text.trim()
        const wordEnd = words[index + 1]?.startMs ?? end
        const reveal = focused
          ? undefined
          : 'opacity-0 group-hover/word:opacity-100 group-focus-within/word:opacity-100'
        return (
          <div
            key={index}
            data-word-row=""
            style={{ height: wordRowHeight }}
            className={cn(columns, 'group/word relative data-dragging:z-10 data-dragging:bg-surface-hover')}
          >
            <div className="relative flex min-w-0 items-center pl-4">
              <div className="absolute inset-y-0 right-full flex items-center pr-2">
                <button
                  type="button"
                  aria-label="Move word"
                  disabled={words.length === 1}
                  className={cn(dragHandleClass, 'h-9', reveal)}
                  onPointerDown={(event) => {
                    if (words.length > 1) actions.current.startDrag(event, index, passage)
                  }}
                >
                  <GripVerticalIcon className="size-4" />
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={cn('hover:bg-foreground/10', reveal)}
                  aria-label={`Play from word ${index + 1}`}
                  disabled={startMs >= duration}
                  onClick={() => playFrom(trackId, startMs)}
                >
                  <PlayIcon className="fill-current" />
                </Button>
              </div>
              <div
                key={revisions[index] ?? 0}
                ref={focused ? editor : undefined}
                data-word-field=""
                role="textbox"
                contentEditable="plaintext-only"
                spellCheck={false}
                suppressContentEditableWarning
                tabIndex={0}
                aria-label={`Word ${index + 1}`}
                className={cn(
                  lyricFieldClass(focused && editing, true, passage.backing),
                  'scrollbar-none overflow-x-auto whitespace-nowrap [&>span]:whitespace-pre',
                )}
                onMouseDown={focusLyricField}
                onFocus={() => {
                  if (!focused || !editing) actions.current.select({ ...item, inStack: true }, true)
                }}
                onInput={(event) => {
                  event.currentTarget.dataset['dirty'] = 'true'
                }}
                onBlur={(event) => {
                  const element = event.currentTarget
                  if (element.dataset['dirty']) {
                    setRevisions((prev) => ({ ...prev, [index]: (prev[index] ?? 0) + 1 }))
                  }
                  actions.current.onEditWord(item, (element.textContent ?? '').replace(/\r?\n/g, ' ').trim())
                }}
                onKeyDown={(event) => {
                  if (!event.nativeEvent.isComposing) actions.current.fieldKey(event, item)
                }}
              >
                <LyricProgress
                  line={{ text: value, startMs, words: [] }}
                  end={wordEnd}
                  selected={markWord === index ? null : undefined}
                />
              </div>
              {focused && anchor !== null && (
                <LyricAnchor key={`anchor-${revisions[index] ?? 0}`} editor={editor} anchor={anchor} boundary={false} />
              )}
            </div>
            <RowTimeControl {...item} actions={actions} value={startMs} end={wordEnd} duration={duration} />
            <HintIconButton
              type="button"
              aria-label="Delete word"
              className={reveal}
              disabled={words.length === 1}
              onClick={() => actions.current.onRemove(item)}
            >
              <Trash2Icon />
            </HintIconButton>
          </div>
        )
      })}
    </div>
  )
}

const SyncRow = memo(function SyncRow({
  stacked,
  anchor,
  index,
  measure,
  row,
  endMs,
  duration,
  last,
  trackId,
  editor,
  actions,
  target,
  editing,
  caret,
}: {
  anchor: SyncRowsProps['anchor']
  stacked: boolean
  index: number
  measure: (element: HTMLLIElement | null) => void
  row: LyricsDraft['rows'][number] | undefined
  endMs: number
  duration: number
  last: boolean
  trackId: Track['id']
  editor: RefObject<HTMLDivElement | null>
  actions: RefObject<RowActions>
  target: FieldTarget | null
  editing: boolean
  caret: LyricCursor
}) {
  const [revisions, setRevisions] = useState({ main: 0, backing: 0 })
  if (!row) return null
  const onlyLine = index === 0 && last
  const selected = target !== null
  const passage = (backing: boolean) => {
    const line = backing ? row.backing : row
    if (!line) return null
    const focused = target !== null && target.backing === backing
    const here = { ...lineTarget(index), backing }
    const end = backing && row.backing ? row.backing.endMs : endMs
    const inline = focused && !target.inStack
    const edit = inline && editing
    const voice = backing ? 'backing' : 'main'
    const header = (
      <div className={cn(columns, 'min-h-12')}>
        <div className="relative flex min-w-0 items-center gap-1">
          <div
            key={revisions[voice]}
            ref={inline ? editor : undefined}
            role="textbox"
            contentEditable="plaintext-only"
            spellCheck={false}
            suppressContentEditableWarning
            tabIndex={0}
            onMouseDown={focusLyricField}
            onFocus={(event) => {
              if (event.target !== event.currentTarget || edit) return
              if (inline && anchor !== null) actions.current.select(target, true, caret)
              else actions.current.select(here, true)
            }}
            onBlur={(event) => {
              const element = event.currentTarget
              if (event.target !== element) return
              const segments = readSegments(element)
              // Rebuild browser-edited nodes only after the selection has left the editor.
              if (element.dataset['dirty']) {
                setRevisions((current) => ({ ...current, [voice]: current[voice] + 1 }))
              }
              actions.current.onEdit(segments.join(''), segments)
            }}
            onInput={(event) => {
              event.currentTarget.dataset['dirty'] = 'true'
            }}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return
              const modified = event.ctrlKey || event.altKey || event.metaKey
              if (!modified && !event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
                if (crossBoundary(event.currentTarget, event.key === 'ArrowRight')) event.preventDefault()
              } else if (!modified && !event.shiftKey && event.key === 'Backspace') {
                actions.current.backspace(event, here)
              } else actions.current.fieldKey(event, here)
            }}
            aria-label={line.text || (backing ? 'Backing' : 'Line')}
            data-mark-target={
              focused && target.word === null && (!line.text || line.words.length > 0)
                ? (line.text ? 'line' : 'empty')
                : undefined
            }
            className={lyricFieldClass(edit && line.words.length === 0, line.startMs !== null, backing)}
          >
            {!line.text && !line.words.length ? (
              <br />
            ) : (
              <LyricProgress
                line={line}
                end={end}
                selected={focused ? target.word : undefined}
                cursor={focused ? caret : null}
                onBoundary={(word) => actions.current.select({ ...here, word }, false, 'boundary')}
              />
            )}
          </div>
          {inline && anchor !== null && (
            <LyricAnchor
              key={`anchor-${revisions[voice]}`}
              editor={editor}
              anchor={anchor}
              boundary={caret === 'boundary'}
            />
          )}
        </div>
        <RowTimeControl
          {...here}
          actions={actions}
          value={line.startMs}
          end={line.startMs === null ? null : end}
          duration={duration}
        />
        <HintIconButton
          type="button"
          className={focused ? undefined : cn(revealAction, revealDisabledAction)}
          aria-label={backing ? 'Delete backing' : 'Delete line'}
          disabled={onlyLine && !backing}
          onClick={() => actions.current.onRemove(here)}
        >
          <Trash2Icon />
        </HintIconButton>
      </div>
    )
    return (
      <>
        {header}
        {stacked && line.words.length > 0 && (
          <WordStack
            passage={here}
            words={line.words}
            selected={focused && target.inStack ? target.word : null}
            markWord={focused ? target.word : null}
            end={end}
            duration={duration}
            trackId={trackId}
            actions={actions}
            editor={editor}
            editing={editing}
            anchor={anchor}
          />
        )}
      </>
    )
  }
  return (
    <li
      ref={measure}
      data-index={index}
      data-row={index}
      className={cn(
        'group absolute inset-x-0 flex items-start border-b border-foreground/5 pl-2 hover:bg-surface-hover data-dragging:z-10 data-dragging:bg-surface-hover',
        row.startMs !== null && 'isolate',
        selected && 'bg-secondary/60',
        last && 'border-b-0',
      )}
    >
      {row.startMs !== null && (
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-clip group-data-[phase=past]:bg-foreground/2">
          <div
            data-line-fill=""
            className="hidden size-full bg-foreground/2 will-change-transform after:absolute after:inset-y-0 after:right-0 after:border-r after:border-foreground/20 after:opacity-[var(--line-edge,0)] group-data-[phase=current]:block"
          />
        </div>
      )}
      <button
        type="button"
        aria-label="Move line"
        disabled={onlyLine}
        className={cn(dragHandleClass, 'group-data-dragging:opacity-100', revealAction, revealDisabledAction)}
        onPointerDown={onlyLine ? undefined : (event) => actions.current.startDrag(event, index)}
      >
        <GripVerticalIcon className="size-4" />
      </button>
      <HintIconButton
        type="button"
        className={cn('mt-2', !selected && revealAction)}
        aria-label="Add line"
        onClick={() => actions.current.onAdd(index)}
      >
        <PlusIcon />
      </HintIconButton>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn('mt-2 mr-2 hover:bg-foreground/10', !selected && revealAction, !selected && revealDisabledAction)}
        aria-label={`Play from line ${index + 1}`}
        disabled={row.startMs === null || row.startMs >= duration}
        onClick={() => {
          if (row.startMs !== null) playFrom(trackId, row.startMs)
        }}
      >
        <PlayIcon className="fill-current" />
      </Button>
      <div className="min-w-0 flex-1">
        {passage(false)}
        {passage(true)}
      </div>
    </li>
  )
})
