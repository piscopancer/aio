import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { HighlightStyle, StreamLanguage, forceParsing, syntaxHighlighting } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { type RefObject, useEffect, useEffectEvent, useRef } from 'react'
import { ScrollArea } from '@/components/ui/scroll-area'
import { backingTag, tagLine } from '@/lib/lrc'
import { cn } from '@/lib/utils'

/** A line stamp `[mm:ss.xx]` or a word stamp `<mm:ss.xx>`. */
const STAMP = /^(?:\[\d+:\d+(?:[.:]\d+)?\]|<\d+:\d+(?:[.:]\d+)?>)/

/** The bracket that closes the stamp or tag being read, if one is open. */
type LrcState = { backing: boolean; closing: ']' | '>' | null }

/** LRC text, the brackets of its tag lines and time stamps marked as `bracket` and what they hold as `meta`, so both recede behind the words. */
const lrc = StreamLanguage.define<LrcState>({
  name: 'lrc',
  startState: () => ({ closing: null, backing: false }),
  token: (stream, state) => {
    if (stream.sol()) state.backing = backingTag.test(stream.string.trim())
    if (state.backing) {
      if (stream.match(/^\s*\[bg:/i) || stream.match(/^\]\s*$/)) return 'bracket'
    }
    const { closing } = state
    if (closing !== null) {
      if (stream.eat(closing) !== undefined) {
        state.closing = null
        return 'bracket'
      }
      stream.eatWhile((char) => char !== closing)
      return 'meta'
    }
    if (!state.backing && stream.sol() && stream.match(tagLine, false)) stream.eatSpace()
    else if (!stream.match(STAMP, false)) {
      // a bracket that opens no stamp is part of the words
      stream.next()
      stream.eatWhile(state.backing ? /[^<\]]/ : /[^[<]/)
      return null
    }
    state.closing = stream.next() === '<' ? '>' : ']'
    return 'bracket'
  },
})

/** Stamps and tag lines in a monospace face, so the stamps line up in a column, dim enough for the words to stand out, with what the brackets hold a shade lighter than the brackets. */
const lrcStyle = HighlightStyle.define([
  { tag: tags.bracket, class: 'font-mono text-subtle-foreground' },
  { tag: tags.meta, class: 'font-mono text-muted-foreground' },
])

/** Gives the editor the app's font, the browser's own caret and selection, the padding around the text and the least height of its typing area, which takes the clicks; CodeMirror's own least height of 100% only fills an editor of a set height. */
const editorTheme = (padding: string, minHeight = '100%') =>
  EditorView.theme({
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'inherit', lineHeight: 'inherit', overflow: 'visible' },
    '.cm-content': { padding, minHeight, caretColor: 'var(--foreground)' },
    '.cm-line': { padding: '0' },
  })

/** How the editor sits: in the form as one more text area, at least as high as the others and at most as they allow, or filling the large window bare, with a larger font and its text in line with the window's title. */
const SIZES = {
  field: {
    className:
      'rounded-md border border-transparent bg-secondary text-sm has-[.cm-focused]:border-input has-[.cm-focused]:bg-accent',
    viewportClassName: 'max-h-64',
    theme: editorTheme('0.625rem 0.75rem', '5rem'),
  },
  large: {
    className: 'min-h-0 flex-1 text-lg',
    viewportClassName: '[&>div]:grid! [&>div]:min-h-full',
    theme: editorTheme('1rem 1.5rem'),
  },
} as const

/** How long the whole text may take to colour at once; lyrics are short, so this is only a guard against a huge paste. */
const PARSE_BUDGET_MS = 500

/** Colours the whole text at once, where the editor would otherwise colour it bit by bit as it scrolls into view. */
const parseWhole = (editor: EditorView) => forceParsing(editor, editor.state.doc.length, PARSE_BUDGET_MS)

/** The CodeMirror editor itself, kept in step with `value`; `viewRef` gets the editor, to focus it or read its text from outside, and `onChange` hears of every edit. */
export function LrcEditor({
  label,
  value,
  onChange,
  size,
  readOnly = false,
  visible = true,
  viewRef,
}: {
  label: string
  value: string
  onChange?: (value: string) => void
  size: keyof typeof SIZES
  readOnly?: boolean
  visible?: boolean
  viewRef: RefObject<EditorView | null>
}) {
  const host = useRef<HTMLDivElement>(null)
  const changed = useEffectEvent((text: string) => onChange?.(text))

  useEffect(() => {
    if (host.current === null) return
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          ...(readOnly
            ? [EditorState.readOnly.of(true), EditorView.editable.of(false)]
            : [history(), keymap.of([...defaultKeymap, ...historyKeymap])]),
          lrc,
          syntaxHighlighting(lrcStyle),
          EditorView.lineWrapping,
          SIZES[size].theme,
          EditorView.contentAttributes.of({
            'aria-label': label,
            ...(readOnly && { 'aria-readonly': 'true', tabindex: '0' }),
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) changed(update.state.doc.toString())
          }),
        ],
      }),
    })
    viewRef.current = editor
    return () => {
      editor.destroy()
      viewRef.current = null
    }
    // made once, keeping its own text, which the effect below brings in line with `value`
  }, [])

  // The hidden Text tab holds Sync's undo history but needs no eager syntax highlighting.
  useEffect(() => {
    if (visible && viewRef.current) parseWhole(viewRef.current)
  }, [visible, viewRef])

  // text set from outside, as by a found match or the other editor of the same field, replaces what the editor holds
  useEffect(() => {
    const editor = viewRef.current
    if (editor === null) return
    const held = editor.state.doc.toString()
    if (held === value) return
    editor.dispatch({ changes: { from: 0, to: held.length, insert: value } })
    parseWhole(editor)
  }, [value, viewRef])

  return (
    <ScrollArea
      className={cn('min-w-0 select-text', SIZES[size].className)}
      viewportClassName={SIZES[size].viewportClassName}
    >
      <div ref={host} className="grid min-w-0 grid-cols-1" />
    </ScrollArea>
  )
}
