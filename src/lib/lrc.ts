import { millisecondsInMinute, millisecondsInSecond } from 'date-fns/constants'
import type { LyricLine, LyricWord } from '@/bindings'

export const STEP_MS = 10
export const USER_SCROLL_HOLD_MS = 3000

export function lyricProgress(ms: number, start: number, end: number) {
  return Math.min(1, Math.max(0, (ms - start) / Math.max(1, end - start)))
}

const time = String.raw`\d+:\d+(?:[.:]\d{1,3})?`
const lineStamp = new RegExp(`^\\[(${time})\\]`)
const wordStamp = new RegExp(`<(${time})>`, 'g')
const timestamp = new RegExp(`^${time}$`)

export function parseTime(value: string) {
  if (!timestamp.test(value)) return null
  const [minutes, seconds, fraction = ''] = value.split(/[.:]/)
  const ms =
    Number(minutes) * millisecondsInMinute + Number(seconds) * millisecondsInSecond + Number(fraction.padEnd(3, '0'))
  return Number.isSafeInteger(ms) ? ms : null
}

export function formatTime(ms: number) {
  const minutes = Math.floor(ms / millisecondsInMinute)
  const seconds = Math.floor((ms % millisecondsInMinute) / millisecondsInSecond)
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(ms % millisecondsInSecond).padStart(3, '0')}`
}

function wordsText(words: LyricWord[]) {
  return words.map((word) => word.text).join('')
}

function voice(text: string, offset: number) {
  const parts = text.split(wordStamp)
  const words: LyricWord[] = []
  if (parts[0] === '') {
    for (let i = 1; i < parts.length; i += 2) {
      const ms = parseTime(parts[i] ?? '')
      const part = parts[i + 1] ?? ''
      if (ms === null) return { text, words: [] }
      if (part.trim()) words.push({ startMs: Math.max(0, ms - offset), text: part })
    }
  }
  return { text: words.length ? wordsText(words) : text, words }
}

function encodeVoice({ text, words }: Pick<LyricLine, 'text' | 'words'>) {
  return words.length ? words.map((word) => `<${formatTime(word.startMs)}>${word.text}`).join('') : text
}

/** Spaces belong to the timing slot, including the absence of a space between syllables. */
function replaceWord(slot: LyricWord, text: string) {
  const before = slot.text.slice(0, slot.text.length - slot.text.trimStart().length)
  const after = slot.text.slice(slot.text.trimEnd().length)
  slot.text = before + text.trim() + after
}

function distribute(parts: string[], start: number, end: number) {
  return parts.map((text, index) => ({ text, startMs: start + Math.floor(((end - start) * index) / parts.length) }))
}

export type Backing = LyricLine & { endMs: number }
type Row = Omit<LyricLine, 'startMs'> & { startMs: number | null; backing: Backing | null }
export type Target = { row: number; backing: boolean; word: number | null }
export type WordSelection = { first: number; last: number; from: number; to: number }
export const lineTarget = (row: number): Target => ({ row, backing: false, word: null })

export const lyricGraphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

function lyricTokens(text: string) {
  const tokens: { text: string; weight: number }[] = []
  let prefix = ''
  for (const [part] of text.matchAll(/\s*\S+\s*/gu)) {
    let weight = 0
    for (const { segment } of lyricGraphemes.segment(part)) {
      if (/[\p{L}\p{N}]/u.test(segment)) weight++
    }
    if (weight) {
      tokens.push({ text: prefix + part, weight })
      prefix = ''
    } else {
      const previous = tokens.at(-1)
      if (previous) previous.text += part
      else prefix += part
    }
  }
  return tokens
}

/** Each existing line or word stamp closes the preceding run of untimed tokens. */
function tokenizeVoice(lines: Pick<Row, 'text' | 'startMs' | 'words'>[], endMs: number) {
  const pending: { word: LyricWord; offset: number }[] = []
  let start = 0
  let weight = 0
  function flush(end: number) {
    for (const { word, offset } of pending) {
      word.startMs = start + Math.round((Math.max(0, end - start) * offset) / weight)
    }
    pending.length = 0
    weight = 0
    start = end
  }

  const results = lines.map((line) => {
    if (line.startMs !== null) flush(line.startMs)
    const words: LyricWord[] = []
    for (const part of line.words.length ? line.words : [line]) {
      if (part !== line && part.startMs !== null) flush(part.startMs)
      const tokens = lyricTokens(part.text)
      if (!tokens.length && part !== line && part.startMs !== null) {
        words.push({ text: part.text, startMs: part.startMs })
      }
      for (const token of tokens) {
        const word = { text: token.text, startMs: start }
        words.push(word)
        pending.push({ word, offset: weight })
        weight += token.weight
      }
    }
    return { line, words }
  })
  flush(endMs)
  for (const { line, words } of results) {
    if (line.startMs === null && words[0]) line.startMs = words[0].startMs
    if (words.length > line.words.length && words.length > 1) line.words = words
  }
}

const offsetTag = /^\[offset:\s*([+-]?\d+)\s*\]$/i
export const backingTag = /^\[bg:(.*)\]$/i
export const tagLine = /^\s*\[[a-z#]+:[^\]]*\]\s*$/i

function parseBacking(raw: string, offset: number) {
  const body = backingTag.exec(raw)?.[1]?.trim()
  if (!body) return null
  const stamps = [...body.matchAll(wordStamp)]
  const last = stamps.at(-1)
  const start = parseTime(stamps[0]?.[1] ?? '')
  const end = parseTime(last?.[1] ?? '')
  if (start === null || end === null || !last || stamps.length < 2 || !body.endsWith(last[0])) return null
  const startMs = Math.max(0, start - offset)
  const endMs = Math.max(startMs, end - offset)
  const { text, words } = voice(body.slice(0, last.index), offset)
  return {
    startMs,
    endMs,
    text: words.length ? text : text.replace(wordStamp, ''),
    words: words.length === 1 && words[0]?.startMs === startMs ? [] : words,
  }
}

function encodeBacking(bg: Backing) {
  const first = bg.words[0]?.startMs === bg.startMs ? '' : `<${formatTime(bg.startMs)}>`
  return `[bg:${first}${encodeVoice(bg)}<${formatTime(bg.endMs)}>]`
}

function encodeLine(row: Row) {
  const stamp = row.startMs === null ? '' : `[${formatTime(row.startMs)}]`
  return stamp + encodeVoice(row)
}

function rescale(row: Row, start: number, end: number, next: number, until: number) {
  const scale = (ms: number) =>
    next + Math.round(Math.max(0, Math.min(1, (ms - start) / Math.max(1, end - start))) * (until - next))
  const move = (word: LyricWord) => ({ ...word, startMs: scale(word.startMs) })
  const bg = row.backing
  return {
    ...row,
    startMs: next,
    words: row.words.map(move),
    backing: bg && { ...bg, startMs: scale(bg.startMs), endMs: scale(bg.endMs), words: bg.words.map(move) },
  }
}

/** A sync edit is applied to a fresh draft, then committed as one change to the LRC document. */
export class LyricsDraft {
  readonly rows: Row[] = []
  private readonly tags: string[] = []
  private readonly originals = new Map<string, string>()

  constructor(
    source: string | LyricsDraft,
    readonly duration: number,
  ) {
    if (source instanceof LyricsDraft) {
      // Sync edits mutate rows and words. The source metadata is fixed after parsing.
      this.tags = source.tags
      this.originals = source.originals
      const copyWord = (word: LyricWord) => ({ ...word })
      this.rows = source.rows.map((row) => ({
        ...row,
        words: row.words.map(copyWord),
        backing: row.backing && { ...row.backing, words: row.backing.words.map(copyWord) },
      }))
      return
    }
    const lines = source.split(/\r?\n/)
    const offset = Number(lines.map((line) => offsetTag.exec(line.trim())).find(Boolean)?.[1] ?? 0)
    let group: Row[] = []
    for (const raw of lines) {
      const line = raw.trim()
      if (offsetTag.test(line)) continue
      const bg = parseBacking(line, offset)
      if (bg && group.length && group.every((row) => !row.backing)) {
        const first = group[0]?.startMs ?? 0
        for (const row of group) {
          const shift = (row.startMs ?? first) - first
          row.backing = {
            ...bg,
            startMs: bg.startMs + shift,
            endMs: bg.endMs + shift,
            words: bg.words.map((word) => ({ ...word, startMs: word.startMs + shift })),
          }
        }
        continue
      }
      if (tagLine.test(line)) {
        this.tags.push(raw)
        continue
      }
      let rest = line
      const starts: number[] = []
      for (let match = lineStamp.exec(rest); match; match = lineStamp.exec(rest)) {
        const ms = parseTime(match[1] ?? '')
        if (ms === null) break
        starts.push(Math.max(0, ms - offset))
        rest = rest.slice(match[0].length)
      }
      const first = starts[0]
      group =
        first === undefined
          ? [{ ...voice(raw, offset), startMs: null, backing: null }]
          : starts.map((startMs) => ({ ...voice(rest.trimStart(), offset + first - startMs), startMs, backing: null }))
      const single = group[0]
      if (single && !offset && starts.length <= 1) this.originals.set(encodeLine(single), raw)
      this.rows.push(...group)
    }
    if (!this.rows.length) this.insert(0)
    const timed = this.rows.filter((row) => row.startMs !== null).sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0))
    let index = 0
    this.rows = this.rows.map((row) => (row.startMs === null ? row : (timed[index++] ?? row)))
  }

  tokenize() {
    tokenizeVoice(this.rows, this.duration)
    for (const { backing } of this.rows) {
      if (backing) tokenizeVoice([backing], backing.endMs)
    }
  }

  serialize() {
    return [
      ...this.tags,
      ...this.rows.flatMap((row) => {
        const encoded = encodeLine(row)
        const line = this.originals.get(encoded) ?? encoded
        return row.backing ? [line, encodeBacking(row.backing)] : [line]
      }),
    ].join('\n')
  }

  next(index: number) {
    for (let at = index + 1; at < this.rows.length; at++) {
      if (this.rows[at]?.startMs != null) return at
    }
    return -1
  }

  end(index: number) {
    return this.rows[this.next(index)]?.startMs ?? this.duration
  }

  segment(target: Target) {
    const row = this.rows[target.row]
    const part = target.backing ? row?.backing : row
    if (!part || !row) return null
    const end = target.backing && row.backing ? row.backing.endMs : this.end(target.row)
    const word = target.word === null ? undefined : part.words[target.word]
    return {
      part,
      start: word?.startMs ?? part.startMs,
      end: target.word === null ? end : (part.words[target.word + 1]?.startMs ?? end),
      text: word?.text ?? part.text,
    }
  }

  edit(target: Target, text: string, segments: string[]) {
    const part = this.segment(target)?.part
    if (!part || part.text === text) return
    part.text = text
    const pieces =
      segments.length === part.words.length && segments.join('') === text ? segments : (text.match(/\S+\s*/g) ?? [])
    part.words =
      pieces.length === part.words.length
        ? part.words.map((item, index) => ({ ...item, text: pieces[index] ?? '' }))
        : []
  }

  editWord(target: Target, text: string) {
    const part = this.segment(target)?.part
    const word = target.word === null ? undefined : part?.words[target.word]
    if (!part || !word || !text.trim()) return
    replaceWord(word, text)
    part.text = wordsText(part.words)
  }

  reorderWords(target: Target, order: number[]) {
    const part = this.segment(target)?.part
    if (!part || order.length !== part.words.length) return
    const texts = part.words.map((word) => word.text)
    order.forEach((from, to) => {
      const slot = part.words[to]
      const text = texts[from]
      if (slot && text !== undefined && from !== to) replaceWord(slot, text)
    })
    part.text = wordsText(part.words)
  }

  splitPoint(target: Target, offset: number, editedText?: string) {
    const segment = this.segment(target)
    if (!segment || segment.start === null || segment.end - segment.start < 2) return null
    const { start, end } = segment
    const text = editedText ?? segment.text
    const left = text.slice(0, offset)
    const right = text.slice(offset)
    if (!left.trim() || !right.trim()) return null
    return { left, right, start, middle: Math.floor((start + end) / 2) }
  }

  split(target: Target, offset: number) {
    const point = this.splitPoint(target, offset)
    const segment = this.segment(target)
    if (!point || !segment) return target
    const index = target.word ?? 0
    segment.part.words.splice(
      index,
      1,
      { startMs: point.start, text: point.left },
      { startMs: point.middle, text: point.right },
    )
    return { ...target, word: index + 1 }
  }

  join(target: Target, last = target.word) {
    const { word } = target
    const part = this.segment(target)?.part
    if (!part || word === null || last === null || last < word || !part.words[last]) return target
    const left = part.words[word - 1]
    if (!left) return target
    left.text += wordsText(part.words.splice(word, last - word + 1))
    if (part.words.length === 1 && left.startMs === part.startMs) part.words = []
    return { ...target, word: part.words.length ? word - 1 : null }
  }

  deleteSelection(target: Target, { first, last, from, to }: WordSelection) {
    const part = this.segment(target)?.part
    const left = part?.words[first]
    const right = part?.words[last]
    if (!part || !left || !right) return null
    const prefix = left.text.slice(0, from)
    const suffix = right.text.slice(to)
    const text = prefix + suffix
    const startMs = prefix.trim() ? left.startMs : right.startMs
    const replacement = text.trim() ? [{ startMs, text }] : []
    part.words.splice(first, last - first + 1, ...replacement)
    const word = Math.min(first, part.words.length - 1)
    const offset = word < first ? (part.words[word]?.text.length ?? 0) : replacement.length ? prefix.length : 0
    part.text = wordsText(part.words)
    if (part.words.length === 1 && part.words[0]?.startMs === part.startMs) part.words = []
    return { target: { ...target, word: part.words.length ? word : null }, offset }
  }

  addBacking(index: number) {
    const row = this.rows[index]
    if (row && row.startMs !== null && !row.backing) {
      row.backing = { startMs: row.startMs, endMs: this.end(index), text: '', words: [] }
    }
    return { ...lineTarget(index), backing: true }
  }

  insert(index: number, startMs: Row['startMs'] = null) {
    this.rows.splice(index, 0, { startMs, text: '', words: [], backing: null })
    return lineTarget(index)
  }

  insertAfter(index: number, position: number) {
    const target = this.insert(index + 1)
    const start = this.rows[this.previousTimed(target.row)]?.startMs ?? 0
    const end = Math.min(this.end(target.row), this.duration)
    const ms = position > start && position < end ? position : Math.floor((start + end) / 2)
    this.setLineStart(target.row, ms)
    return target
  }

  remove(target: Target) {
    const row = this.rows[target.row]
    if (target.word !== null) {
      const part = this.segment(target)?.part
      if (!part || part.words.length < 2 || !part.words[target.word]) return target
      const [removed] = part.words.splice(target.word, 1)
      const first = part.words[0]
      const last = part.words.at(-1)
      if (target.word === 0 && removed && first) {
        first.startMs = removed.startMs
        first.text = first.text.trimStart()
      }
      if (target.word === part.words.length && last) last.text = last.text.trimEnd()
      part.text = wordsText(part.words)
      if (part.words.length === 1) part.words = []
      return { ...target, word: null }
    }
    if (target.backing && row) row.backing = null
    else this.rows.splice(target.row, 1)
    return lineTarget(Math.max(0, Math.min(target.row, this.rows.length - 1)))
  }

  reorder(order: number[]) {
    const result = order.map((from, to) => {
      const row = this.rows[from]
      const slot = this.rows[to]
      if (!row || !slot || from === to) return row
      if (slot.startMs === null || row.startMs === null) return { ...row, startMs: slot.startMs }
      return rescale(row, row.startMs, this.end(from), slot.startMs, this.end(to))
    })
    this.rows.splice(0, this.rows.length, ...result.filter((row) => row !== undefined))
  }

  private previousTimed(index: number) {
    for (let at = index - 1; at >= 0; at--) {
      if (this.rows[at]?.startMs != null) return at
    }
    return -1
  }

  private setLineStart(index: number, ms: number, fromWord = false) {
    const row = this.rows[index]
    const before = this.previousTimed(index)
    const previous = this.rows[before]
    const end = this.end(index)
    if (!row || ms < 0 || ms <= (previous?.startMs ?? -1) || ms >= end || ms >= this.duration) return false
    const old = row.startMs
    if (previous?.startMs != null && (previous.words.at(-1)?.startMs ?? -1) >= ms) {
      previous.words = rescale(previous, previous.startMs, old ?? end, previous.startMs, ms).words
    }
    if (!fromWord && old !== null && row.words[0] && row.words[0].startMs < ms) {
      row.words = rescale(row, old, end, ms, end).words
    }
    row.startMs = ms
    if (row.words[0]) row.words[0].startMs = ms
    return true
  }

  adjust(target: Target, edge: 'start' | 'end', ms: number) {
    const row = this.rows[target.row]
    const part = this.segment(target)?.part
    if (!row || !part || ms < 0 || ms > this.duration) return false
    const at = target.word === null ? null : target.word + Number(edge === 'end')
    const word = at === null ? undefined : part.words[at]
    const until = target.backing && row.backing ? row.backing.endMs : this.end(target.row)
    if (at === 0 && word && !target.backing) {
      if (ms >= (part.words[1]?.startMs ?? until)) return false
      return this.setLineStart(target.row, ms, true)
    }
    if (at !== null && at > 0 && word) {
      const before = part.words[at - 1]?.startMs
      if (
        ms < (before === undefined ? (part.startMs ?? 0) : before + 1) ||
        ms >= (part.words[at + 1]?.startMs ?? until)
      )
        return false
      word.startMs = ms
      return true
    }
    if (target.backing && row.backing) {
      const bg = row.backing
      if (edge === 'start') {
        if (ms >= (bg.words[1]?.startMs ?? bg.endMs)) return false
        if (bg.words[0]) bg.words[0].startMs = ms
        bg.startMs = ms
      } else {
        if (ms <= (bg.words.at(-1)?.startMs ?? bg.startMs)) return false
        bg.endMs = ms
      }
      return true
    }
    if (edge === 'start') return this.setLineStart(target.row, ms)
    if (row.startMs === null || ms <= row.startMs) return false
    const next = this.next(target.row)
    if (next >= 0) {
      const following = this.rows[next]
      if (ms === this.duration && following && !following.text && !following.backing && this.next(next) < 0) {
        this.rows.splice(next, 1)
        return true
      }
      return this.setLineStart(next, ms)
    }
    if (ms >= this.duration) return false
    this.insert(target.row + 1)
    return this.setLineStart(target.row + 1, ms)
  }

  private nextWordTarget(target: Target) {
    const { backing } = target
    for (let row = target.row + 1; row < this.rows.length; row++) {
      const line = this.rows[row]
      const part = backing ? line?.backing : line
      if (!part) continue
      return { target: { ...target, row, word: part.words.length ? 0 : null }, done: false }
    }
    return { target, done: true }
  }

  private moveMarkBoundary(index: number, ms: number) {
    const row = this.rows[index]
    if (!row) return false
    // Keep document order when a new mark crosses an existing line boundary.
    const before = this.rows.slice(0, index).filter((line) => line.startMs !== null)
    const after = this.rows.slice(index + 1).filter((line) => line.startMs !== null)
    if (ms < before.length || ms >= this.duration - after.length) return false
    const changed = new Set([row])
    row.startMs = ms
    let boundary = ms
    for (const line of before.toReversed()) {
      if (line.startMs === null || line.startMs < boundary) break
      line.startMs = --boundary
      changed.add(line)
    }
    boundary = ms
    for (const line of after) {
      if (line.startMs === null || line.startMs > boundary) break
      line.startMs = ++boundary
      changed.add(line)
    }
    const timed = [...before, row, ...after]
    for (const [at, line] of timed.entries()) {
      const next = timed[at + 1]
      if (!changed.has(line) && !(next && changed.has(next))) continue
      const start = line.startMs ?? 0
      const end = next?.startMs ?? this.duration
      for (const item of line.words) item.startMs = Math.max(start, Math.min(end - 1, item.startMs))
    }
    return true
  }

  mark(target: Target, ms: number, continueWords = false) {
    const { row, word, backing } = target
    const segment = this.segment({ ...target, word: null })
    if (!segment || ms < 0 || ms >= this.duration) return null
    const bg = backing ? this.rows[row]?.backing : null
    if (word !== null) {
      const { part, start, end } = segment
      const selected = part.words[word]
      if (!selected || start === null) return null
      const backingShift = bg && ms >= end ? ms - selected.startMs : null
      if (bg) {
        bg.startMs = Math.min(bg.startMs, ms)
        if (ms >= end) bg.endMs = Math.min(this.duration, ms + Math.max(1, end - selected.startMs))
      } else if (ms < start) {
        if (!this.moveMarkBoundary(row, ms)) return null
      } else if (ms >= end) {
        const next = this.next(row)
        const lastEnd = this.duration - this.rows.slice(next + 1).filter((line) => line.startMs !== null).length - 1
        const until = Math.min(lastEnd, ms + Math.max(1, end - selected.startMs))
        if (next < 0 || until <= ms || !this.moveMarkBoundary(next, until)) return null
      }
      if (word === 0) part.startMs = ms
      for (const item of part.words.slice(0, word)) item.startMs = Math.min(item.startMs, ms)
      const rest = part.words.slice(word)
      const until = bg?.endMs ?? this.end(row)
      const moved = backingShift === null
        ? distribute(rest.map((item) => item.text), ms, until)
        : rest.map((item) => ({ ...item, startMs: Math.min(until - 1, item.startMs + backingShift) }))
      part.words.splice(word, rest.length, ...moved)
      if (word === part.words.length - 1) return this.nextWordTarget(target)
      return { target: { ...target, word: word + 1 }, done: false }
    }
    if (bg) {
      const { startMs, endMs } = bg
      if (ms >= endMs) bg.endMs = Math.min(this.duration, ms + Math.max(1, endMs - startMs))
      bg.startMs = ms
      if (bg.words.some((item) => item.startMs < ms)) {
        bg.words = distribute(bg.words.map((item) => item.text), ms, bg.endMs)
      } else if (bg.words[0]) {
        bg.words[0].startMs = ms
      }
      return continueWords ? this.nextWordTarget(target) : { target, done: true }
    }
    const empty = this.rows.every((item) => !item.text.trim() && !item.backing)
    if (empty && segment.start !== null && !this.rows[row + 1]) {
      if (ms <= segment.start || ms >= segment.end) return null
      return { target: this.insert(row + 1, ms), done: false }
    }
    if (!this.setLineStart(row, ms)) {
      if (!this.moveMarkBoundary(row, ms)) return null
      const first = segment.part.words[0]
      if (first) first.startMs = ms
    }
    if (continueWords) return this.nextWordTarget(target)
    const next = this.rows[row + 1] ? lineTarget(row + 1) : null
    return { target: next ?? target, done: !empty && !next }
  }
}

export function backingByLine(source: string, duration: number) {
  if (!/\[bg:/i.test(source)) return []
  return new LyricsDraft(source, duration).rows.filter((row) => row.startMs !== null).map((row) => row.backing)
}
