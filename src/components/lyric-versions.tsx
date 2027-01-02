import { useQuery } from '@tanstack/react-query'
import { ChevronDownIcon, PlusIcon } from 'lucide-react'
import { Reorder } from 'motion/react'
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { LyricVersion, TrackId } from '@/bindings'
import { ChipLabel, ChipRemoveButton, FilledChip } from '@/components/chip-label'
import { ConfirmationDialogContent } from '@/components/confirmation-dialog-content'
import { Dialog } from '@/components/ui/dialog'
import { Marquee } from '@/components/marquee'
import { LabeledField } from '@/components/ui/field-label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Input, InputFrame } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger, fieldPopoverProps } from '@/components/ui/popover'
import { tabPillClass, tabPillListClass, tabPillTrackClass } from '@/components/ui/tab-pills'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { emptyLanguage, languageSuggestions, lyricLanguage } from '@/lib/lyric-languages'
import { queries } from '@/lib/query'
import { ROW_GAP, useListVirtualizer } from '@/lib/virtual'
import { cn } from '@/lib/utils'

export const translation = 'Translation'
const suggestions = ['Original', 'Romanization', translation, 'Transliteration']
export const emptyVersion: LyricVersion = { language: emptyLanguage, description: '', text: '' }
const optionClass = 'group flex w-full items-center truncate rounded-md py-1.5 pr-3 pl-2 text-left text-sm font-normal hover:bg-foreground/10 [&:is([aria-selected=true],[aria-pressed=true])]:bg-foreground/15'
const optionListPadding = 'p-1'
const triggerClass = 'group flex h-9 min-w-0 items-center justify-between gap-1 rounded-md bg-foreground/10 px-2 text-sm [&[data-state=open]>svg]:rotate-180'

export function duplicateLyrics(versions: LyricVersion[]) {
  const seen = new Set<string>()
  return versions.some(({ language, description, text }) => {
    if (!text.trim()) return false
    const key = language + description
    if (seen.has(key)) return true
    seen.add(key)
    return false
  })
}

export function DuplicateWarning() {
  return <p className="text-xs text-destructive">Use a different description for lyrics in the same language.</p>
}

function highlight(text: string, query: string) {
  const start = query ? text.toLowerCase().indexOf(query) : -1
  if (start === -1) return text
  const end = start + query.length
  return <>{text.slice(0, start)}<mark className="rounded-sm bg-foreground/20 text-foreground">{text.slice(start, end)}</mark>{text.slice(end)}</>
}

function LanguageCode({ code, query }: { code: string; query: string }) {
  return (
    <span className="shrink-0 rounded-full bg-current/10 px-1.5 py-0.5 text-[0.6875rem] font-normal uppercase leading-none text-muted-foreground">
      {highlight(code, query)}
    </span>
  )
}

function LanguagePreview({ language, fallback, description, compact, query = '' }: {
  query?: string
  language: string
  fallback?: string
  description?: string
  compact?: boolean
}) {
  const item = lyricLanguage(language)
  const label = description || item?.label || fallback || 'Empty'
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2 text-left">
      <span className="min-w-0 flex-1">
        <Marquee className={cn(!item && !fallback && 'text-muted-foreground')}>{highlight(label, query)}</Marquee>
        {!compact && item && description && <Marquee className="text-xs text-muted-foreground">{item.label}</Marquee>}
      </span>
      {item && <LanguageCode code={item.code} query={query} />}
    </span>
  )
}

function versionFallback(index: number) {
  return 'Lyrics ' + (index + 1)
}

function VersionPreview({ version, index, compact = false }: { version: LyricVersion; index: number; compact?: boolean }) {
  const { language, description } = version
  const fallback = description || versionFallback(index)
  return <LanguagePreview language={language} fallback={fallback} description={description} compact={compact} />
}

const languageRowHeight = 32

function LanguageOptions({ listId, options, active, query, pick }: {
  listId: string
  options: ReturnType<typeof languageSuggestions>
  active: number
  query: string
  pick: (language: string) => void
}) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const offset = Number(options.grouped)
  const { listRef, items, totalSize, rowTransform, centerRow } = useListVirtualizer(
    viewport, options.codes.length + offset, languageRowHeight,
  )
  const previousRow = useRef<number | null>(null)
  useLayoutEffect(() => {
    const row = active + offset
    if (!viewport || active < 0 || previousRow.current === row) return
    if (previousRow.current === null) {
      centerRow(row)
    } else {
      const top = row * (languageRowHeight + ROW_GAP)
      const bottom = top + languageRowHeight
      if (top < viewport.scrollTop) viewport.scrollTop = top
      else if (bottom > viewport.scrollTop + viewport.clientHeight) viewport.scrollTop = bottom - viewport.clientHeight
    }
    previousRow.current = row
  }, [viewport, active, offset, centerRow])

  return (
    <ScrollArea viewportRef={setViewport} className="max-h-56" style={{ height: totalSize }}>
      <div id={listId} role="listbox" aria-label="Language" ref={listRef} className="relative" style={{ height: totalSize }}>
        {items.map(({ index, size, start }) => {
          const position = index - offset
          const code = options.codes[position]
          const style = { height: size, transform: rowTransform(start) }
          if (!code) return (
            <p key="artist" style={style} className="absolute inset-x-0 top-0 flex items-center px-2 text-xs text-muted-foreground">
              У этого автора
            </p>
          )
          return (
            <button
              type="button"
              role="option"
              tabIndex={-1}
              id={listId + '-' + position}
              key={code}
              style={style}
              aria-selected={position === active}
              className={cn(optionClass, 'absolute inset-x-0 top-0')}
              onClick={() => pick(code)}
            >
              <LanguagePreview language={code} query={query} />
            </button>
          )
        })}
      </div>
    </ScrollArea>
  )
}

type Fields = {
  artist: string
  id: TrackId
  value: LyricVersion
  onChange: (value: LyricVersion) => void
}

function LanguageField({ artist, id, value, onChange, inline }: Fields & { inline: boolean }) {
  const anchor = useRef<HTMLDivElement>(null)
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState<string>()
  const [cursor, setCursor] = useState<string | undefined>()
  const { data: known } = useQuery({ ...queries.lyricLanguages(artist, id), enabled: open && !!artist })
  const language = lyricLanguage(value.language)
  const query = search?.trim().toLowerCase() ?? ''
  const options = useMemo(() => languageSuggestions(query, known ?? []), [query, known])
  const selected = language?.language ?? emptyLanguage
  const active = options.codes.indexOf(cursor ?? (query ? options.best : selected) ?? emptyLanguage)
  const shown = open && options.codes.length > 0

  const close = () => {
    setOpen(false)
    setSearch(undefined)
    setCursor(undefined)
  }
  const pick = (language: string) => {
    onChange({ ...value, language })
    close()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setOpen(true)
      const next = active + (event.key === 'ArrowDown' ? 1 : -1)
      setCursor(options.codes[Math.max(0, Math.min(next, options.codes.length - 1))])
    } else if (open && event.key === 'Enter') {
      event.preventDefault()
      const code = options.codes[active]
      if (code) pick(code)
    } else if (open && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }

  return (
    <LabeledField label="Language" htmlFor={listId + '-input'} className="min-w-0">
      <Popover open={shown} onOpenChange={(next) => next ? setOpen(true) : close()}>
        <PopoverAnchor asChild>
          <InputFrame
            ref={anchor}
            onMouseDown={(event) => {
              if (event.button !== 0 || event.target instanceof HTMLInputElement) return
              event.preventDefault()
              event.currentTarget.querySelector('input')?.focus()
              setOpen(true)
            }}
            className={cn(
              'group min-w-0 gap-2 rounded-md border border-transparent pr-2 text-sm font-normal text-muted-foreground has-focus-visible:border-input has-focus-visible:bg-accent',
              inline ? 'h-10 bg-secondary pl-3' : 'h-9 bg-foreground/10 pl-2',
            )}
          >
            <div className="relative flex min-w-0 flex-1 items-center">
              <Input
                id={listId + '-input'}
                role="combobox"
                aria-expanded={shown}
                aria-autocomplete="list"
                aria-controls={shown ? listId : undefined}
                aria-activedescendant={shown && active >= 0 ? listId + '-' + active : undefined}
                autoComplete="off"
                spellCheck={false}
                value={search ?? language?.label ?? ''}
                placeholder={!language && search === undefined ? 'Empty' : undefined}
                onMouseDown={(event) => {
                  const input = event.currentTarget
                  if (event.button !== 0 || input === document.activeElement) return
                  event.preventDefault()
                  input.focus()
                }}
                onFocus={({ currentTarget }) => {
                  const end = currentTarget.value.length
                  currentTarget.setSelectionRange(end, end)
                  setOpen(true)
                }}
                onClick={() => setOpen(true)}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setCursor(undefined)
                  setOpen(true)
                }}
                onBlur={close}
                onKeyDown={onKeyDown}
                className={cn(
                  'h-5 rounded-none border-0 bg-transparent p-0 font-normal text-foreground focus-visible:bg-transparent',
                  language && search === undefined && 'group-hover:text-transparent focus:text-foreground!',
                )}
              />
              {language && search === undefined && (
                <Marquee className="pointer-events-none absolute inset-0 hidden text-foreground group-hover:block group-focus-within:hidden!">
                  {language.label}
                </Marquee>
              )}
            </div>
            {language && search === undefined && (
              <LanguageCode code={language.code} query="" />
            )}
            <ChevronDownIcon className={cn('pointer-events-none size-4 shrink-0 transition-transform', shown && 'rotate-180')} />
          </InputFrame>
        </PopoverAnchor>
        <PopoverContent
          {...fieldPopoverProps(anchor, cn('min-w-72', optionListPadding))}
          sideOffset={4}
          onMouseDown={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <LanguageOptions key={query} listId={listId} options={options} active={active} query={query} pick={pick} />
        </PopoverContent>
      </Popover>
    </LabeledField>
  )
}

export function VersionFields({ artist, id, value, onChange, inline = false }: Fields & { inline?: boolean }) {
  const descriptionId = useId()
  return (
    <div className={cn('grid gap-2', inline && 'grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3')}>
      <LanguageField artist={artist} id={id} value={value} onChange={onChange} inline={inline} />
      <LabeledField label="Description" htmlFor={descriptionId} className="min-w-0">
        <Input id={descriptionId} className="font-normal text-foreground" value={value.description} onChange={(e) => onChange({ ...value, description: e.target.value })} />
      </LabeledField>
      <div className={cn('flex flex-wrap gap-1', inline && 'col-start-2')}>
        {suggestions.map((description) => {
          const button = (
            <button type="button" key={description} aria-pressed={value.description === description}
              className={inline ? undefined : 'rounded-full bg-foreground/5 px-2 py-1 text-xs hover:bg-foreground/10 aria-pressed:bg-foreground/20'}
              onClick={() => onChange({ ...value, description })}>
              {inline ? <ChipLabel>{description}</ChipLabel> : description}
            </button>
          )
          return inline ? (
            <FilledChip key={description} className="cursor-pointer pr-2.5 hover:bg-foreground/15 aria-pressed:bg-foreground/20">
              {button}
            </FilledChip>
          ) : button
        })}
      </div>
    </div>
  )
}

export function VersionPicker({ versions, selected, onSelect, extra, className }: {
  versions: LyricVersion[]
  selected: number
  onSelect: (index: number) => void
  extra?: 'Add as new' | 'LRCLIB' | undefined
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const active = versions[selected]
  const select = (index: number) => { onSelect(index); setOpen(false) }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger aria-label="Lyrics" className={cn(triggerClass, className)}>
        {active ? <VersionPreview version={active} index={selected} compact /> : extra}
        <ChevronDownIcon className="size-3.5 shrink-0 transition-transform" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className={cn('grid max-h-72 w-64 auto-rows-max grid-cols-1 overflow-y-auto', optionListPadding)}
        style={{ gap: ROW_GAP }}
      >
        {extra === 'Add as new' && <button type="button" aria-pressed={!active} className={optionClass} onClick={() => select(-1)}>{extra}</button>}
        {versions.map((v, i) => (
          <button type="button" key={i} aria-pressed={selected === i} className={optionClass} onClick={() => select(i)}>
            <VersionPreview version={v} index={i} />
          </button>
        ))}
        {extra === 'LRCLIB' && <button type="button" aria-pressed={!active} className={optionClass} onClick={() => select(-1)}>{extra}</button>}
      </PopoverContent>
    </Popover>
  )
}

export function useVersionDraft(initial: LyricVersion[]) {
  const [versions, setVersions] = useState(() => (initial.length ? initial : [emptyVersion]).map((v, key) => ({ ...v, key })))
  const [selected, select] = useState(0)
  const active = versions.find((v) => v.key === selected)
  const update = (value: LyricVersion) => setVersions((all) => all.map((v) => v.key === selected ? { ...value, key: selected } : v))
  const add = () => {
    const key = Math.max(...versions.map((v) => v.key)) + 1
    setVersions([...versions, { ...emptyVersion, key }])
    select(key)
  }
  const remove = (key: number) => {
    const rest = versions.filter((v) => v.key !== key)
    setVersions(rest.length ? rest : [{ ...emptyVersion, key: key + 1 }])
    if (key === selected) select(rest[0]?.key ?? key + 1)
  }
  return { versions, setVersions, selected, select, update, active: active ?? emptyVersion, add, remove }
}

const versionAction = 'grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10'

export type VersionDraft = ReturnType<typeof useVersionDraft>

export function VersionTabs({ draft, artist, id }: Pick<Fields, 'artist' | 'id'> & { draft: VersionDraft }) {
  const { versions, setVersions, selected, select, active, update, add, remove } = draft
  const [deleteKey, setDeleteKey] = useState<number | null>(null)
  const [draggedKey, setDraggedKey] = useState<number | null>(null)
  const deleteIndex = versions.findIndex((v) => v.key === deleteKey)
  const target = versions[deleteIndex]
  const strip = useRef<HTMLDivElement>(null)
  const boundsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const viewport = strip.current
    if (!viewport) return
    const scrollTabs = (event: WheelEvent) => {
      if (event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY) return
      if (viewport.scrollWidth <= viewport.clientWidth) return
      event.preventDefault()
      viewport.scrollLeft += event.deltaY
    }
    viewport.addEventListener('wheel', scrollTabs, { passive: false })
    return () => viewport.removeEventListener('wheel', scrollTabs)
  }, [])

  useLayoutEffect(() => {
    const viewport = strip.current
    const tab = viewport?.querySelector<HTMLElement>('[data-state="active"]')
    if (!viewport || !tab) return
    const bounds = viewport.getBoundingClientRect()
    const item = tab.getBoundingClientRect()
    if (item.left < bounds.left) viewport.scrollLeft += item.left - bounds.left
    else if (item.right > bounds.right) viewport.scrollLeft += item.right - bounds.right
  }, [selected])

  return (
    <div className="grid min-w-0 gap-3 pb-1">
      <Tabs value={String(selected)} onValueChange={(key) => select(Number(key))} className="min-w-0 justify-self-start max-w-full">
        <TabsList aria-label="Lyrics" className={tabPillListClass}>
          <ScrollArea
            orientation="horizontal"
            viewportRef={strip}
            className="-mb-1 min-w-0 pb-1 [&_[data-slot=scroll-area-scrollbar]]:pt-1 [&_[data-slot=scroll-area-scrollbar]]:pb-0"
            viewportClassName="rounded-r-full overscroll-x-contain"
          >
            <div ref={boundsRef} className="w-max">
              <Reorder.Group axis="x" values={versions} onReorder={setVersions} className="flex gap-0.5">
                {versions.map((v, index) => (
                  <Reorder.Item
                    key={v.key}
                    value={v}
                    layout="position"
                    dragConstraints={boundsRef}
                    onMeasureDragConstraints={(bounds) => {
                      // Match the scroll-adjusted coordinates used by layoutScroll.
                      const scrollLeft = strip.current?.scrollLeft ?? 0
                      return { ...bounds, left: bounds.left + scrollLeft, right: bounds.right + scrollLeft }
                    }}
                    dragElastic={0}
                    dragMomentum={false}
                    onDragStart={() => setDraggedKey(v.key)}
                    onDragEnd={() => setDraggedKey(null)}
                    dragTransition={{ bounceStiffness: 1600, bounceDamping: 80 }}
                    transition={{ layout: { type: 'tween', ease: 'easeOut', duration: 0.1 } }}
                    className={cn(
                      tabPillTrackClass,
                      'group relative shrink-0 touch-pan-y rounded-full',
                      // Reorder.Item resets its inline z-index whenever the drag offset crosses zero.
                      draggedKey === v.key && 'z-10!',
                    )}
                  >
                    <TabsTrigger
                      value={String(v.key)}
                      className={cn(tabPillClass, 'max-w-48 cursor-grab font-normal py-0 pr-8 pl-3 active:cursor-grabbing data-[state=active]:bg-foreground/15')}
                    >
                      {!v.description && !lyricLanguage(v.language) ? (
                        <span className="grid tabular-nums">
                          <span aria-hidden className="invisible col-start-1 row-start-1">{versionFallback(versions.length - 1)}</span>
                          <span className="col-start-1 row-start-1 text-left">{versionFallback(index)}</span>
                        </span>
                      ) : (
                        <VersionPreview version={v} index={index} compact />
                      )}
                    </TabsTrigger>
                    <ChipRemoveButton
                      aria-label="Delete lyrics"
                      className="pointer-events-none absolute top-1 right-1 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100"
                      onPointerDownCapture={(event) => event.stopPropagation()}
                      onClick={() => setDeleteKey(v.key)}
                    />
                  </Reorder.Item>
                ))}
              </Reorder.Group>
            </div>
          </ScrollArea>
          <button type="button" aria-label="Add lyrics" className={cn(versionAction, 'hover:text-foreground')} onClick={add}>
            <PlusIcon className="size-4" />
          </button>
        </TabsList>
      </Tabs>
      <Dialog open={!!target} onOpenChange={(open) => { if (!open) setDeleteKey(null) }}>
        {target && (
          <ConfirmationDialogContent
            title="Delete lyrics?"
            action="Delete"
            variant="light"
            pending={false}
            onConfirm={() => {
              remove(target.key)
              setDeleteKey(null)
            }}
          >
            <span className="font-semibold text-foreground">
              {target.description || lyricLanguage(target.language)?.label || versionFallback(deleteIndex)}
            </span>{' '}
            will be removed from this song.
          </ConfirmationDialogContent>
        )}
      </Dialog>
      <VersionFields key={selected} artist={artist} id={id} value={active} onChange={update} inline />
      {duplicateLyrics(versions) && <DuplicateWarning />}
    </div>
  )
}
