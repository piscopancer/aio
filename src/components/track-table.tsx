import { useMutation, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { formatDistance, formatDistanceStrict, fromUnixTime } from 'date-fns'
import { millisecondsInMinute } from 'date-fns/constants'
import {
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  EyeOffIcon,
  type LucideIcon,
  PauseIcon,
  PlayIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react'
import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  memo,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { Album, DownloadView, PlaybackContext, Presence, Track, TrackId } from '@/bindings'
import { ArtistLinks } from '@/components/artist-menu'
import { Cover, SourceCover } from '@/components/cover'
import { downloadButtonPercent, isActive, stageLabel } from '@/components/downloads-button'
import { Equalizer } from '@/components/equalizer'
import { Hint } from '@/components/hint'
import { Marquee } from '@/components/marquee'
import { RecycleTrackDialog, TrackMenu, copyTrackFiles } from '@/components/track-menu'
import { trackRowCoverClass, trackRowHeight } from '@/components/track-row-layout'
import { type TrackRowStatus, trackArtistText, trackTitleColor } from '@/components/track-text'
import { isNativeTrackDrag, trackDragProps } from '@/lib/dnd'
import { formatClock } from '@/lib/format'
import { useLocateRequest } from '@/lib/locate'
import { contextKey, currentItem, player, sameContext, showOrder, usePlayer } from '@/lib/player'
import { mutations, queries } from '@/lib/query'
import { matcher, matchesFirst, trackMatcher } from '@/lib/search'
import {
  type TrackSort,
  type TrackSortKey,
  artistTrackOrder,
  cycleTrackSort,
  sortTracks,
  useTrackSorts,
} from '@/lib/track-sort'
import { cn } from '@/lib/utils'
import { ViewVisibilityContext, useMainListVirtualizer } from '@/lib/virtual'

/** Album pages omit the album column. Songs and folder pages show the file creation date. */
const columns = {
  full: 'grid-cols-[2.5rem_minmax(0,6fr)_minmax(0,4fr)_4.5rem]',
  album: 'grid-cols-[2.5rem_minmax(0,1fr)_4.5rem]',
  withAdded: 'grid-cols-[2.5rem_minmax(0,6fr)_minmax(0,4fr)_4.5rem_8rem]',
} as const
const addedDateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'medium' })

type DropEdge = 'before' | 'after'

type TrackTableProps = {
  tracks: Track[]
  downloads?: readonly TrackDownload[]
  artistAlbums?: readonly Album[]
  context: PlaybackContext
  query: string
}

type Selection = { ids: ReadonlySet<TrackId>; anchor: TrackId | null }
const emptySelection: Selection = { ids: new Set(), anchor: null }

type TrackDownload = ReturnType<typeof trackDownload>
const noDownloads: readonly TrackDownload[] = []

function trackDownload({ id, title, artist, artists, album, albumArtists, year, durationMs, cover }: DownloadView) {
  return {
    kind: 'download' as const,
    id,
    title,
    artist,
    artists,
    album,
    albumArtists,
    year,
    durationMs,
    cover,
    discNo: null,
    trackNo: null,
    fileCreatedAt: null,
  }
}

export function useTrackDownloads(includes: (download: DownloadView) => boolean) {
  const { data = noDownloads } = useQuery({
    ...queries.downloads(),
    select: (downloads) =>
      downloads.filter((download) => isActive(download.stage) && includes(download)).map(trackDownload),
  })
  return data
}

/** Virtualized track list of a view, sortable by its column headers; playing from it makes `context` the playback context, in the order shown. */
export function TrackTable(props: TrackTableProps) {
  return <TrackTableView key={contextKey(props.context)} {...props} />
}

function TrackTableView({
  tracks: pageTracks,
  downloads = noDownloads,
  artistAlbums,
  context: pageContext,
  query,
}: TrackTableProps) {
  const key = contextKey(pageContext)
  const visible = use(ViewVisibilityContext)
  // pages build a fresh context object on every render, which would defeat the memoized rows
  const context = useMemo(() => pageContext, [key])
  const showAdded = context.kind === 'songs' || context.kind === 'folder'
  const layout = context.kind === 'album' ? 'album' : showAdded ? 'withAdded' : 'full'
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!showAdded) return undefined
    const refreshNow = () => setNow(Date.now())
    refreshNow()
    const timer = setInterval(refreshNow, millisecondsInMinute)
    window.addEventListener('focus', refreshNow)
    document.addEventListener('visibilitychange', refreshNow)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refreshNow)
      document.removeEventListener('visibilitychange', refreshNow)
    }
  }, [pageTracks, showAdded])
  const sort = useTrackSorts((sorts) => sorts[context.kind])
  const tracks = useMemo(() => sortTracks(pageTracks, sort), [pageTracks, sort])
  const trackRows = useMemo(() => matchesFirst(tracks, trackMatcher(query)), [tracks, query])
  const rows = useMemo(() => {
    if (downloads.length === 0) return trackRows
    const items: (Track | TrackDownload)[] = [...pageTracks]
    if (sort === undefined && layout === 'album') {
      for (const download of downloads) {
        const index = items.findIndex(
          (item) => item.discNo !== null || item.trackNo !== null || item.title > download.title,
        )
        items.splice(index < 0 ? items.length : index, 0, download)
      }
    } else if (sort === undefined && artistAlbums !== undefined) {
      const { orderOf, compare } = artistTrackOrder(artistAlbums)
      const orders = items.map(orderOf)
      for (const download of downloads) {
        const order = orderOf(download)
        const before = orders.findIndex((other) => compare(order, other) < 0)
        const index = before < 0 ? items.length : before
        items.splice(index, 0, download)
        orders.splice(index, 0, order)
      }
    } else {
      items.push(...downloads)
    }
    const matchesDownload = matcher(query)
    const matchesByTrack = new Map(trackRows.map(({ item, match }) => [item, match]))
    return matchesFirst(sortTracks(items, sort), (item) =>
      'kind' in item ? matchesDownload(item.title, [item.artist, item.album]) : matchesByTrack.get(item) === true,
    )
  }, [artistAlbums, downloads, layout, pageTracks, query, sort, trackRows])
  const grouped = trackRows[0]?.match === true && trackRows.at(-1)?.match === false
  // the player follows the order of the visible table when the rows have been rearranged
  useEffect(() => {
    if (!visible || (sort === undefined && !grouped)) return undefined
    return showOrder(
      context,
      trackRows.map(({ item }) => item.id),
    )
  }, [context, sort, grouped, trackRows, visible])
  const { listRef, items, totalSize, scrollMargin, centerRow } = useMainListVirtualizer(rows.length, trackRowHeight)
  const [selection, setSelection] = useState(emptySelection)
  const [recycling, setRecycling] = useState<readonly Track[] | null>(null)
  const { mutate: removeFromPlaylist } = useMutation(mutations.removeFromPlaylist())
  const selectedTracks = useMemo(
    () => trackRows.flatMap(({ item }) => (selection.ids.has(item.id) ? [item] : [])),
    [trackRows, selection.ids],
  )

  const selectRow = useCallback(
    (id: TrackId, event: MouseEvent<HTMLDivElement>) => {
      listRef.current?.focus({ preventScroll: true })
      const { ctrlKey, metaKey, shiftKey, type } = event
      const toggle = ctrlKey || metaKey

      setSelection((previous) => {
        if (type === 'contextmenu') {
          return previous.ids.has(id) ? previous : { ids: new Set([id]), anchor: id }
        }
        if (shiftKey) {
          const anchor = trackRows.findIndex(({ item }) => item.id === previous.anchor)
          const target = trackRows.findIndex(({ item }) => item.id === id)
          if (anchor >= 0 && target >= 0) {
            const ids = new Set(toggle ? previous.ids : undefined)
            for (const { item } of trackRows.slice(Math.min(anchor, target), Math.max(anchor, target) + 1)) {
              ids.add(item.id)
            }
            return { ids, anchor: previous.anchor }
          }
        }
        if (toggle) {
          const ids = new Set(previous.ids)
          if (ids.has(id)) ids.delete(id)
          else ids.add(id)
          return { ids, anchor: id }
        }
        return { ids: new Set([id]), anchor: id }
      })
    },
    [listRef, trackRows],
  )

  const handleSelectionKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    // Radix menus are portaled but their key events still bubble through React.
    if (event.defaultPrevented || event.target !== event.currentTarget || event.altKey || event.shiftKey) return
    const withControl = event.ctrlKey || event.metaKey
    if (withControl && event.code === 'KeyA') {
      event.preventDefault()
      setSelection({ ids: new Set(trackRows.map(({ item }) => item.id)), anchor: trackRows[0]?.item.id ?? null })
    } else if (withControl && event.code === 'KeyC' && selectedTracks.length > 0) {
      event.preventDefault()
      if (!event.repeat) copyTrackFiles(selectedTracks)
    } else if (!withControl && event.key === 'Escape' && selectedTracks.length > 0) {
      event.preventDefault()
      setSelection(emptySelection)
    } else if (!withControl && event.key === 'Delete' && selectedTracks.length > 0) {
      event.preventDefault()
      if (event.repeat) return
      if (context.kind === 'playlist') {
        removeFromPlaylist({ id: context.id, trackIds: selectedTracks.map(({ id }) => id) })
      } else {
        const files = selectedTracks.filter((track) => track.presence === 'present')
        if (files.length > 0) setRecycling(files)
      }
    }
  }

  const locate = useLocateRequest((state) => (state.request?.key === key ? state.request : null))
  // Wait until the destination viewport is visible before centring the selected song.
  useEffect(() => {
    if (!visible || locate?.key !== key) return
    const index = rows.findIndex(({ item }) => !('kind' in item) && item.id === locate.trackId)
    if (index < 0) return
    useLocateRequest.setState({ request: null })
    setSelection({ ids: new Set([locate.trackId]), anchor: locate.trackId })
    centerRow(index)
  }, [locate, key, rows, centerRow, visible])
  const playlistReorder = usePlaylistReorder(context, tracks)
  // drag positions refer to the playlist's own order, so pause reordering while the table groups matches
  const reorder = sort === undefined && !grouped ? playlistReorder : undefined

  return (
    <div className="px-6 pb-10">
      {rows[0]?.match === false && (
        <p role="status" className="sr-only">
          No matching songs
        </p>
      )}
      <div
        className={cn(
          'sticky top-0 z-10 -mx-6 mb-2 grid h-9 items-center gap-4 border-b bg-surface px-10 text-sm text-muted-foreground',
          columns[layout],
        )}
      >
        <span className="text-center">#</span>
        <SortHeader kind={context.kind} column="title" sort={sort} label="Title">
          Title
        </SortHeader>
        {layout !== 'album' && (
          <SortHeader kind={context.kind} column="album" sort={sort} label="Album">
            Album
          </SortHeader>
        )}
        <SortHeader kind={context.kind} column="duration" sort={sort} label="Duration" align="end" className="pr-6">
          <ClockIcon className="size-4" />
        </SortHeader>
        {showAdded && (
          <SortHeader kind={context.kind} column="fileCreatedAt" sort={sort} label="Added" align="end" className="pr-6">
            Added
          </SortHeader>
        )}
      </div>
      <div
        ref={listRef}
        role="group"
        aria-label="Songs"
        tabIndex={0}
        onKeyDown={handleSelectionKeys}
        className="relative focus:outline-none"
        style={{ height: totalSize }}
      >
        {items.map((item) => {
          const row = rows[item.index]
          if (row === undefined) return null
          const { item: track, match } = row
          return (
            // scrolling only moves this wrapper; the memoized row inside renders again only when its own data changes
            <div
              key={'kind' in track ? `download-${track.id}` : track.id}
              className="absolute top-0 left-0 w-full"
              style={{
                height: trackRowHeight,
                transform: `translateY(${item.start - scrollMargin}px)`,
              }}
            >
              {'kind' in track ? (
                <DownloadingTrackRow download={track} layout={layout} dimmed={!match} />
              ) : (
                <TrackRow
                  track={track}
                  context={context}
                  layout={layout}
                  now={now}
                  position={layout === 'album' ? (track.trackNo ?? item.index + 1) : item.index + 1}
                  selected={selection.ids.has(track.id)}
                  selection={selection.ids.has(track.id) && selectedTracks.length > 1 ? selectedTracks : undefined}
                  dimmed={!match}
                  dropEdge={reorder?.drop?.trackId === track.id ? reorder.drop.edge : undefined}
                  reorder={reorder?.handlers}
                  onSelect={selectRow}
                  onRecycle={setRecycling}
                />
              )}
            </div>
          )
        })}
      </div>
      {recycling !== null && (
        <RecycleTrackDialog
          tracks={recycling}
          onClose={() => setRecycling(null)}
          restoreFocus={() => listRef.current?.focus({ preventScroll: true })}
        />
      )}
    </div>
  )
}

const DownloadingTrackRow = memo(function DownloadingTrackRow({
  download,
  layout,
  dimmed,
}: {
  download: TrackDownload
  layout: keyof typeof columns
  dimmed: boolean
}) {
  const cancel = useMutation(mutations.cancelDownload())
  const { data: stage } = useQuery({
    ...queries.downloads(),
    select: (downloads) => downloads.find(({ id }) => id === download.id)?.stage,
  })
  if (stage === undefined || !isActive(stage)) return null
  const percent = downloadButtonPercent(stage)

  return (
    <div className={cn('size-full', dimmed && 'opacity-35')}>
      <div className={cn('grid size-full items-center gap-4 rounded-md px-4 motion-safe:animate-pulse', columns[layout])}>
        <Hint label={stageLabel(stage)}>
          <button
            type="button"
            aria-label={`Cancel downloading ${download.title}`}
            aria-disabled={cancel.isPending}
            className="group/cancel relative grid size-6 cursor-pointer place-items-center justify-self-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            onClick={() => {
              if (!cancel.isPending) cancel.mutate(download.id)
            }}
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="absolute inset-0 size-full -rotate-90">
              <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" className="text-foreground/20" />
              {percent > 0 && (
                <circle
                  cx="12"
                  cy="12"
                  r="10"
                  pathLength="100"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeDasharray={100}
                  strokeDashoffset={100 - percent}
                  className="text-primary motion-safe:transition-[stroke-dashoffset]"
                />
              )}
            </svg>
            <XIcon
              aria-hidden="true"
              className="size-3 opacity-0 group-focus-visible/cancel:opacity-100 group-hover/cancel:opacity-100"
            />
          </button>
        </Hint>
        <div className="flex min-w-0 items-center gap-3">
          {layout !== 'album' && <SourceCover source={download.cover} className={trackRowCoverClass} />}
          <div className="flex min-w-0 flex-col">
            <Marquee className="text-base">{download.title}</Marquee>
            {download.artist !== '' && <Marquee className={trackArtistText}>{download.artist}</Marquee>}
          </div>
        </div>
        {layout !== 'album' && <Marquee className="text-sm text-muted-foreground">{download.album}</Marquee>}
        <span className="pr-4 text-right text-sm text-muted-foreground tabular-nums">
          {download.durationMs === null ? null : formatClock(download.durationMs)}
        </span>
      </div>
    </div>
  )
})

/** One track of the table with its menus and links, the costly part of a frame while scrolling. */
const TrackRow = memo(function TrackRow({
  track,
  context,
  layout,
  now,
  position,
  selected,
  selection,
  dimmed,
  dropEdge,
  reorder,
  onSelect,
  onRecycle,
}: {
  track: Track
  context: PlaybackContext
  layout: keyof typeof columns
  now: number
  position: number
  selected: boolean
  selection: readonly Track[] | undefined
  dimmed: boolean
  dropEdge: DropEdge | undefined
  reorder: ReorderHandlers | undefined
  onSelect: (id: TrackId, event: MouseEvent<HTMLDivElement>) => void
  onRecycle: (tracks: readonly Track[]) => void
}) {
  const status = usePlayer((state): TrackRowStatus => {
    if (currentItem(state)?.track.id !== track.id) return 'idle'
    if (state.context === null || !sameContext(state.context, context)) return 'elsewhere'
    return state.isPlaying ? 'playing' : 'paused'
  })
  const dragTracks = () =>
    track.presence === 'present'
      ? (selection ?? [track]).filter(({ presence }) => presence === 'present')
      : []

  return (
    <TrackMenu track={track} context={context} selection={selection} onRecycle={onRecycle}>
      <div
        {...trackDragProps(track, dragTracks, () => reorder?.start(track.id), reorder?.end)}
        onDragOver={reorder && ((event) => reorder.over(event, track.id))}
        onDrop={reorder?.land}
        onDragEnd={reorder?.end}
        onClick={(event) => onSelect(track.id, event)}
        onContextMenu={(event) => onSelect(track.id, event)}
        onDoubleClick={() => track.presence === 'present' && player.play(context, track.id)}
        data-drop={dropEdge}
        className={cn(
          'group grid size-full items-center gap-4 rounded-md px-4 hover:bg-foreground/10',
          'data-[drop=after]:shadow-[inset_0_-2px_0_var(--primary)] data-[drop=before]:shadow-[inset_0_2px_0_var(--primary)]',
          columns[layout],
          selected && 'bg-foreground/20 hover:bg-foreground/20',
          dimmed && 'opacity-35',
          track.presence !== 'present' && 'text-muted-foreground *:not-first:opacity-50',
        )}
      >
        {track.presence === 'present' ? (
          <IndexCell
            status={status}
            position={position}
            onPlay={() =>
              status === 'playing' || status === 'paused' ? player.toggle() : player.play(context, track.id)
            }
          />
        ) : (
          <UnplayableMark presence={track.presence} />
        )}
        <div className="flex min-w-0 items-center gap-3">
          {layout !== 'album' && <Cover src={track.cover} kind="track" className={trackRowCoverClass} />}
          <div className="flex min-w-0 flex-col">
            <Marquee className={cn('text-base', trackTitleColor[status])}>{track.title}</Marquee>
            <ArtistLinks artists={track.artists} className={trackArtistText} />
          </div>
        </div>
        {layout !== 'album' &&
          (track.albumId === null ? (
            // a song on no album leaves the cell empty, keeping the grid's column
            <span />
          ) : (
            <Marquee className="text-sm text-muted-foreground group-hover:text-foreground">
              <Link to="/albums/$albumId" params={{ albumId: track.albumId }} className="hover:underline">
                {track.album}
              </Link>
            </Marquee>
          ))}
        <span className="pr-4 text-right text-sm text-muted-foreground tabular-nums">
          {formatClock(track.durationMs)}
        </span>
        {layout === 'withAdded' && track.fileCreatedAt !== null && (
          <AddedTime timestamp={track.fileCreatedAt} now={now} />
        )}
      </div>
    </TrackMenu>
  )
})

function AddedTime({ timestamp, now }: { timestamp: NonNullable<Track['fileCreatedAt']>; now: number }) {
  const date = fromUnixTime(timestamp)
  const relative =
    Math.abs(now - date.getTime()) < millisecondsInMinute
      ? formatDistance(date, now, { addSuffix: true })
      : formatDistanceStrict(date, now, { addSuffix: true, roundingMethod: 'floor' })

  return (
    <div className="flex min-w-0 justify-end pr-4">
      <Hint label={addedDateFormatter.format(date)}>
        <time dateTime={date.toISOString()} className="truncate text-right text-sm text-muted-foreground tabular-nums">
          {relative}
        </time>
      </Hint>
    </div>
  )
}

/** Column header that cycles the table through descending, ascending and the page's own order, with a chevron while it sorts; a header aligned to the `end` puts the chevron before its content, so the content stays in line with the cells below. */
function SortHeader({
  kind,
  column,
  sort,
  label,
  align = 'start',
  className,
  children,
}: {
  kind: PlaybackContext['kind']
  column: TrackSortKey
  sort: TrackSort | undefined
  label: string
  align?: 'start' | 'end'
  className?: string
  children: ReactNode
}) {
  const direction = sort?.key === column ? sort.direction : undefined
  const Chevron = direction === 'desc' ? ChevronDownIcon : ChevronUpIcon
  return (
    <button
      type="button"
      aria-label={`Sort by ${label.toLowerCase()}`}
      onClick={() => cycleTrackSort(kind, column)}
      className={cn(
        // the whole cell and a little of the gaps beside it take the click
        '-mx-2 flex cursor-pointer items-center gap-1.5 self-stretch px-2 hover:text-foreground',
        direction !== undefined && 'text-foreground',
        // reversed, the row starts at the right edge, so the content keeps it and the chevron goes to its left
        align === 'end' && 'flex-row-reverse',
        className,
      )}
    >
      {children}
      {direction !== undefined && <Chevron className="size-4 text-primary" />}
    </button>
  )
}

/** Why a song a playlist still lists cannot be played, told where its play button would be. */
const unplayable = {
  hidden: { icon: EyeOffIcon, hint: 'Its folder is hidden from the library' },
  missing: { icon: TriangleAlertIcon, hint: 'The file is no longer in your library' },
} as const satisfies Record<Exclude<Presence, 'present'>, { icon: LucideIcon; hint: string }>

function UnplayableMark({ presence }: { presence: keyof typeof unplayable }) {
  const { icon: Icon, hint } = unplayable[presence]
  return (
    <Hint label={hint}>
      <Icon className="size-4 justify-self-center text-muted-foreground" />
    </Hint>
  )
}

function IndexCell({ status, position, onPlay }: { status: TrackRowStatus; position: number; onPlay: () => void }) {
  const Icon = status === 'playing' ? PauseIcon : PlayIcon
  return (
    <div className="flex justify-center">
      <span
        className={cn(
          'tabular-nums group-hover:hidden',
          status === 'idle' ? 'text-muted-foreground' : trackTitleColor[status],
        )}
      >
        {status === 'playing' ? <Equalizer /> : position}
      </span>
      <button
        type="button"
        aria-label={status === 'playing' ? 'Pause' : 'Play'}
        onClick={(event) => {
          event.stopPropagation()
          onPlay()
        }}
        className="hidden cursor-pointer group-hover:block"
      >
        <Icon className="size-4 fill-current" />
      </button>
    </div>
  )
}

type ReorderHandlers = {
  start: (trackId: TrackId) => void
  over: (event: DragEvent<HTMLElement>, trackId: TrackId) => void
  land: (event: DragEvent<HTMLElement>) => void
  end: () => void
}

/** Drag-and-drop reordering of playlist rows, `undefined` outside playlists; the handlers never change, so rows stay memoized while a drag moves the drop mark. */
function usePlaylistReorder(context: PlaybackContext, tracks: Track[]) {
  const { mutate: move } = useMutation(mutations.movePlaylistTrack())
  const dragged = useRef<TrackId | null>(null)
  const [drop, setDrop] = useState<{ trackId: TrackId; edge: DropEdge } | null>(null)
  // the handlers read the latest values through this ref instead of closing over one render
  const latest = useRef({ context, tracks, drop, move })
  latest.current = { context, tracks, drop, move }

  const handlers = useMemo<ReorderHandlers>(() => {
    const end = () => {
      dragged.current = null
      setDrop(null)
    }
    return {
      start: (trackId) => {
        dragged.current = trackId
      },
      over: (event, trackId) => {
        if (dragged.current === null) return
        event.preventDefault()
        event.dataTransfer.dropEffect = isNativeTrackDrag(event) ? 'copy' : 'move'
        const { top, height } = event.currentTarget.getBoundingClientRect()
        const edge = event.clientY < top + height / 2 ? 'before' : 'after'
        const current = latest.current.drop
        if (current?.trackId !== trackId || current.edge !== edge) setDrop({ trackId, edge })
      },
      land: (event) => {
        event.preventDefault()
        const { context, tracks, drop, move } = latest.current
        const draggedId = dragged.current
        const from = tracks.findIndex((track) => track.id === draggedId)
        const target = tracks.findIndex((track) => track.id === drop?.trackId)
        end()
        if (context.kind !== 'playlist' || from < 0 || target < 0 || draggedId === null || drop === null) return
        const insert = drop.edge === 'before' ? target : target + 1
        // the backend inserts into the order that remains after taking the track out
        const to = insert > from ? insert - 1 : insert
        if (to !== from) move({ id: context.id, trackId: draggedId, to })
      },
      end,
    }
  }, [])

  if (context.kind !== 'playlist') return undefined
  return { drop, handlers }
}
