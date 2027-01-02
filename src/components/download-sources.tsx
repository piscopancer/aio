import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { openUrl } from '@tauri-apps/plugin-opener'
import { CircleAlertIcon, ExternalLinkIcon, ClockIcon, PencilIcon, PanelLeftCloseIcon, PanelLeftOpenIcon } from 'lucide-react'
import { cycleOnlinePlaylistSort, type OnlinePlaylistSort } from '@/lib/track-sort'
import { useContext, useEffect, useMemo, useState } from 'react'
import type { FoundSong, Service } from '@/bindings'
import { FoundSongCover, PreviewIcon } from '@/components/found-song-row'
import { Hint } from '@/components/hint'
import { LibrarySongBadge, LibrarySongPreview, likelyLibraryRowClass } from '@/components/library-song-preview'
import { serviceIconSize, serviceNames } from '@/components/service-icon'
import { SongDownloadButton } from '@/components/song-download-button'
import { TrackDuration, TrackSortHeader } from '@/components/track-table-cells'
import {
  selectedTrackRowClass,
  trackRowCoverClass,
  trackRowHeight,
  trackRowStyle,
  trackTableHeaderClass,
  trackTableRowClass,
} from '@/components/track-row-layout'
import { trackArtistText, trackTitleColor } from '@/components/track-text'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu'
import { SelectionCheckbox } from '@/components/ui/checkbox'
import { CountPill } from '@/components/ui/tab-pills'
import { ScrollArea } from '@/components/ui/scroll-area'
import { type DownloadOrigin, originFolder, originPlaylists } from '@/lib/download-dialog-history'
import type { SearchSource } from '@/lib/downloads'
import { reportError } from '@/lib/errors'
import { useLayout } from '@/lib/layout'
import { useLibrarySongMatches } from '@/lib/library-song-matches'
import { OnlineLocation, OnlineQueueMenu, useOnlinePlayback } from '@/components/online-playback'
import { create } from 'zustand'
import { queries, queryClient } from '@/lib/query'
import { cn } from '@/lib/utils'
import { ROW_GAP, useListVirtualizer } from '@/lib/virtual'

const websites = {
  youtubeMusic: { icon: '/assets/youtube-music.png', search: 'https://music.youtube.com/search' },
  liveMuz: { icon: '/assets/livemuz.png', search: 'https://livemuz.com/search/' },
  mp3Uk: { icon: '/assets/mp3uk.png', search: 'https://mp3uk.net/search/' },
  hitparad: { icon: '/assets/hitparad.png', search: 'https://hitparad.fm/tracks/' },
  muzrecord: { icon: '/assets/muzrecord.png', search: 'https://muzrecord.com/index.php?do=search&subaction=search' },
  muzSky: { icon: '/assets/muzsky.png', search: 'https://muzsky.net/search/' },
} as const satisfies Record<SearchSource, { icon: string; search: string }>

function visitWebsite(service: SearchSource, query: string) {
  const url = new URL(websites[service].search)
  if (!query) {
    url.pathname = '/'
    url.search = ''
  } else if (service === 'hitparad') {
    url.pathname += encodeURIComponent(query.toLowerCase().split(/\s+/).join('-'))
  } else {
    url.searchParams.set(service === 'muzrecord' ? 'story' : 'q', query)
  }
  void openUrl(url.href).catch(reportError)
}

function useSource(query: string, service: SearchSource, disabledSources: readonly Service[]) {
  const disabled = disabledSources.includes(service)
  const search = useInfiniteQuery({ ...queries.downloadSongPages(query, service), enabled: !disabled && query !== '' })
  const songs = useMemo(() => {
    const byUrl = new Map<FoundSong['videoUrl'], FoundSong>()
    for (const page of search.data?.pages ?? []) {
      for (const song of page.songs) {
        if (!byUrl.has(song.videoUrl)) byUrl.set(song.videoUrl, song)
      }
    }
    return [...byUrl.values()]
  }, [search.data])
  return { service, disabled, search, songs, count: search.data?.pages[0]?.total ?? songs.length }
}

export function useSongSources(query: string, disabled: readonly Service[]) {
  return {
    youtubeMusic: useSource(query, 'youtubeMusic', disabled),
    liveMuz: useSource(query, 'liveMuz', disabled),
    mp3Uk: useSource(query, 'mp3Uk', disabled),
    hitparad: useSource(query, 'hitparad', disabled),
    muzrecord: useSource(query, 'muzrecord', disabled),
    muzSky: useSource(query, 'muzSky', disabled),
  } satisfies Record<SearchSource, ReturnType<typeof useSource>>
}

export const downloadFooterClass = 'border-t p-3'
const sourceActionClass = 'hover:bg-foreground/15'
const sourceIconSlotClass = cn(trackRowCoverClass, 'grid shrink-0 place-items-center')
const sourceRowClass =
  'relative flex h-13 w-full cursor-pointer items-center gap-2 rounded-md px-1.5 text-sm font-medium hover:bg-surface-hover'

export function SourceSidebar({
  sources,
  active,
  onSelect,
  draft,
  saving,
  onSave,
  onDraftChange,
  searching,
  query,
}: {
  sources: ReturnType<typeof useSongSources>
  active: SearchSource
  onSelect: (service: SearchSource) => void
  draft: SearchSource[] | null
  saving: boolean
  onSave: (draft: SearchSource[]) => void
  onDraftChange: (draft: SearchSource[] | null) => void
  searching: boolean
  query: string
}) {
  const collapsed = useLayout((state) => state.sourcesCompact)
  const compact = collapsed && draft === null
  const all = Object.values(sources)
  const enabled = all.filter((source) => !source.disabled)
  const disabled = all.filter((source) => source.disabled)
  const rows = draft === null ? enabled : [...enabled, ...disabled]
  const toggle = compact ? 'Expand sources' : 'Collapse sources'
  return (
    <nav aria-label="Sources" className={cn('flex shrink-0 flex-col rounded-lg bg-surface', compact ? 'w-17' : 'w-60')}>
      <div className="flex shrink-0 items-center gap-2 border-b px-3.5 py-2 font-semibold">
        <div className={sourceIconSlotClass}>
          <Hint label={toggle} side="right">
            <Button
              size="icon"
              variant="ghost"
              aria-label={toggle}
              disabled={draft !== null}
              aria-expanded={!compact}
              onClick={() => useLayout.setState({ sourcesCompact: !compact })}
            >
              {compact ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}
            </Button>
          </Hint>
        </div>
        {!compact && 'Sources'}
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-1 p-2">
          {rows.map(({ service, search, count }) => {
            const name = serviceNames[service]
            const icon = (
              <span className={cn(sourceIconSlotClass, 'bg-black')}>
                <img alt="" src={websites[service].icon} className={cn(serviceIconSize, 'rounded-sm object-contain')} />
              </span>
            )
            if (draft !== null) {
              const checked = !draft.includes(service)
              const last = checked && draft.length === all.length - 1
              return (
                <label key={service} className={cn(sourceRowClass, last && 'cursor-not-allowed')}>
                  {icon}
                  {name}
                  <SelectionCheckbox
                    className="ml-auto cursor-inherit"
                    checked={checked}
                    disabled={last || saving}
                    onCheckedChange={(value) =>
                      onDraftChange(value === true ? draft.filter((item) => item !== service) : [...draft, service])
                    }
                  />
                </label>
              )
            }
            const button = (
              <button
                type="button"
                aria-label={name}
                aria-pressed={service === active}
                onClick={() => onSelect(service)}
                className={cn(
                  sourceRowClass,
                  'aria-pressed:bg-surface-hover',
                  searching && search.isSuccess && count === 0 && 'opacity-40',
                )}
              >
                {icon}
                {!compact && name}
                {searching && (
                  <span className={cn('flex shrink-0', compact ? 'absolute right-0 bottom-0' : 'ml-auto')}>
                    {search.isError ? (
                      <CircleAlertIcon className="size-4 text-destructive" />
                    ) : search.isPending ? (
                      <span className="skeleton-pulse h-4 w-7 rounded-full" />
                    ) : (
                      <CountPill count={count} />
                    )}
                  </span>
                )}
              </button>
            )
            return (
              <ContextMenu key={service}>
                <Hint side="right" label={search.error ? name + ' · ' + search.error.message : name}>
                  <ContextMenuTrigger asChild>{button}</ContextMenuTrigger>
                </Hint>
                <ContextMenuContent>
                  <ContextMenuItem onSelect={() => visitWebsite(service, query)}>
                    <ExternalLinkIcon />
                    Visit website
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            )
          })}
        </div>
      </ScrollArea>
      <div className={cn('flex shrink-0 justify-center gap-2', downloadFooterClass)}>
        {draft === null ? (
          <Hint label={compact ? 'Edit' : undefined} side="right">
            <Button
              type="button"
              variant="secondary"
              className={cn(sourceActionClass, 'bg-transparent', compact ? 'size-10 p-0' : 'w-full')}
              aria-label="Edit"
              onClick={() => onDraftChange(disabled.map(({ service }) => service))}
            >
              <PencilIcon />
              {!compact && 'Edit'}
            </Button>
          </Hint>
        ) : (
          <>
            <Button
              type="button"
              className={cn(sourceActionClass, 'flex-1 bg-foreground/10')}
              variant="secondary"
              disabled={saving}
              onClick={() => onDraftChange(null)}
            >
              Cancel
            </Button>
            <Button type="button" className="flex-1" disabled={saving} onClick={() => onSave(draft)}>
              Save
            </Button>
          </>
        )}
      </div>
    </nav>
  )
}

export const bitrateText = (value: FoundSong['bitrate']) => (value == null ? '—' : value + ' kbps')

type ResultsProps = {
  location?: OnlineLocation | undefined
  origin: DownloadOrigin
  onPick: ((song: FoundSong) => void) | undefined
  onQueued?: (song: FoundSong) => void
  playlist?: boolean
  sort?: OnlinePlaylistSort | undefined
}

const audioConcurrency = 3
const pendingAudio = new Set<() => Promise<void>>()
let audioInFlight = 0

/** Share the limit between visible rows and the filter, including while changing tabs. */
function queueAudio(url: FoundSong['videoUrl'], done?: () => void) {
  const request = async () => {
    await queryClient.prefetchQuery(queries.downloadSongAudio(url))
    done?.()
  }
  pendingAudio.add(request)
  loadSongAudio()
  return () => { pendingAudio.delete(request) }
}

function loadSongAudio() {
  for (const request of pendingAudio) {
    if (audioInFlight >= audioConcurrency) break
    pendingAudio.delete(request)
    audioInFlight++
    void request().finally(() => {
      audioInFlight--
      loadSongAudio()
    })
  }
}

const highBitrate = 300
const mediumBitrate = 192

export function BitrateFilter({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <Hint label={`${highBitrate}+ kbps`}>
      <label className="ml-auto flex h-10 cursor-pointer items-center gap-2 text-sm font-semibold">
        <SelectionCheckbox checked={checked} onCheckedChange={(value) => onChange(value === true)} />
        HQ
      </label>
    </Hint>
  )
}

const useHq = create<boolean>(() => false)

export function useBitrateFilter(songs: FoundSong[]) {
  const hq = useHq()
  const setHq = useHq.setState
  const [checked, setChecked] = useState(() => new Map<FoundSong['videoUrl'], FoundSong['bitrate']>())
  const { matches, batch } = useMemo(() => {
    const batch: FoundSong['videoUrl'][] = []
    if (!hq) return { matches: songs, batch }
    const matches: FoundSong[] = []
    for (const song of songs) {
      const url = song.videoUrl
      if (song.bitrate == null && !checked.has(url)) {
        batch.push(url)
        if (batch.length === audioConcurrency) break
        continue
      }
      // A later match must never appear ahead of an unchecked song.
      if (batch.length) continue
      const bitrate = checked.get(url) ?? song.bitrate
      if (bitrate != null && bitrate >= highBitrate) matches.push(song)
    }
    return { matches, batch }
  }, [songs, hq, checked])

  const checkBatch = useMemo(() => {
    if (!batch.length) return null
    return () => {
      let remaining = batch.length
      const cancel = batch.map((url) => queueAudio(url, () => {
        if (--remaining !== 0) return
        const results = batch.map((link) => {
          const audio = queryClient.getQueryData(queries.downloadSongAudio(link).queryKey)
          return [link, audio?.bitrate] as const
        })
        setChecked((previous) => new Map([...previous, ...results]))
      }))
      return () => {
        remaining = 0
        for (const stop of cancel) stop()
      }
    }
  }, [batch])
  return { matches, hq, setHq, checkBatch }
}

function BitratePill({ value, loading }: { value: FoundSong['bitrate']; loading: boolean }) {
  if (value == null) return loading ? <span className="skeleton-pulse inline-block h-5 w-10 rounded-full align-middle" /> : '—'
  return (
    <Hint label={bitrateText(value)}>
      <span
        className={cn(
          'inline-flex min-w-10 justify-center rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums',
          value >= highBitrate
            ? 'bg-primary text-primary-foreground'
            : value >= mediumBitrate
              ? 'bg-primary/20 text-primary'
              : 'bg-foreground/10 text-muted-foreground',
        )}
      >
        {value}
      </span>
    </Hint>
  )
}

function useSongAudio(song: FoundSong, includeAlbum = false) {
  const { data, isPending, isFetching } = useQuery({ ...queries.downloadSongAudio(song.videoUrl), enabled: false })
  const needed = song.bitrate == null || (includeAlbum && !song.album)
  useEffect(() => {
    return needed ? queueAudio(song.videoUrl) : undefined
  }, [needed, song.videoUrl])
  return { data, loading: isPending || isFetching }
}

const playlistColumns = 'grid-cols-[minmax(0,1fr)_4.5rem_4.5rem_3.5rem]'
const linkedColumns = 'grid-cols-[minmax(0,1fr)_4.5rem_4.5rem]'

function PlaylistColumn({ column, sort }: { column: OnlinePlaylistSort['key']; sort: OnlinePlaylistSort | undefined }) {
  const direction = sort?.key === column ? sort.direction : undefined
  return (
    <th
      scope="col"
      aria-sort={direction && (direction === 'asc' ? 'ascending' : 'descending')}
      className={cn('flex min-w-0 self-stretch', column === 'duration' && 'justify-end pr-4')}
    >
      <TrackSortHeader column={column} sort={sort} onSort={() => cycleOnlinePlaylistSort(column)} />
    </th>
  )
}

const resultColumns =
  cn(playlistColumns, '@min-[560px]/results:grid-cols-[minmax(0,6fr)_minmax(0,4fr)_4.5rem_4.5rem_3.5rem]')

export function SongResultsTable({
  songs,
  viewport,
  selectedUrl,
  dimFrom = songs.length,
  ...props
}: ResultsProps & {
  songs: FoundSong[]
  viewport: HTMLDivElement | null
  dimFrom?: number
  selectedUrl?: FoundSong['videoUrl'] | undefined
}) {
  const { playlist, sort, onPick } = props
  const columns = playlist ? (onPick ? playlistColumns : linkedColumns) : resultColumns
  const { listRef, items } = useListVirtualizer<HTMLTableSectionElement>(viewport, songs.length, trackRowHeight, 3)
  const before = items[0]?.index ?? 0
  const after = songs.length - before - items.length
  const stride = trackRowHeight + ROW_GAP
  const context = useContext(OnlineLocation)
  const { locate } = props.location ?? context
  const locatedIndex = locate ? songs.findIndex(song => song.videoUrl === locate.videoUrl) : -1
  useEffect(() => {
    if (!viewport || locatedIndex < 0) return
    const top = playlist && listRef.current
      ? listRef.current.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop
      : stride / 2
    viewport.scrollTop = top + locatedIndex * stride - viewport.clientHeight / 2 + stride / 2
  }, [locate, locatedIndex, viewport, stride, playlist, listRef])
  const matches = useLibrarySongMatches()
  return (
    <table aria-label={playlist ? 'Playlist songs' : undefined} aria-rowcount={songs.length + 1} className="block text-left text-sm">
      <thead className="contents">
        <tr className={cn(trackTableHeaderClass, columns, '-mx-4 px-6 *:font-normal')}>
          {playlist ? (
            <>
              <PlaylistColumn column="title" sort={sort} />
              <PlaylistColumn column="duration" sort={sort} />
            </>
          ) : (
            <>
              <th scope="col" className="text-left">Title</th>
              <th scope="col" className="hidden text-left @min-[560px]/results:block">Album</th>
              <th scope="col" className="pr-4">
                <ClockIcon aria-label="Duration" className="ml-auto size-4" />
              </th>
            </>
          )}
          <th scope="col" className="text-right">Bitrate</th>
          {onPick && <th scope="col"><span className="sr-only">Download</span></th>}
        </tr>
      </thead>
      <tbody
        ref={listRef}
        className="isolate grid grid-cols-1"
        style={{ rowGap: ROW_GAP, paddingTop: before * stride, paddingBottom: after * stride }}
      >
        {items.map(({ index }) => {
          const song = songs[index]
          if (!song) return null
          return (
            <ResultRow
              key={song.videoUrl}
              dimmed={index >= dimFrom}
              columns={columns}
              index={index}
              selected={song.videoUrl === selectedUrl}
              song={song}
              tracks={matches(song)}
              {...props}
            />
          )
        })}
      </tbody>
    </table>
  )
}

function ResultRow({
  location,
  dimmed,
  columns,
  playlist,
  index,
  selected,
  song,
  tracks,
  onQueued,
  origin,
  onPick,
}: ResultsProps & {
  dimmed: boolean
  columns: string
  index: number
  selected: boolean
  song: FoundSong
  tracks: ReturnType<ReturnType<typeof useLibrarySongMatches>>
}) {
  const { status, listen } = useOnlinePlayback(song, location)
  const { data, loading } = useSongAudio(song, !playlist)
  const album = song.album || data?.album
  const action = (
    <SongDownloadButton
      song={song}
      activeDownloadsOnly={false}
      origin={origin}
      showDownloadHint={!tracks.length}
      folder={originFolder(origin)}
      playlistIds={originPlaylists(origin)}
      onQueued={() => onQueued?.(song)}
    />
  )
  const row = (
    <tr
      style={trackRowStyle}
      aria-rowindex={index + 2}
      aria-selected={selected}
      onClick={onPick && (() => onPick(song))}
      className={cn(
        trackTableRowClass,
        columns,
        'px-2',
        onPick ? 'cursor-pointer' : !tracks.length && 'odd:bg-secondary/50',
        tracks.length > 0 && likelyLibraryRowClass,
        selected && selectedTrackRowClass,
        dimmed && 'opacity-35',
      )}
    >
      <td className="min-w-0">
        <div className="flex items-center gap-3">
          {!onPick ? (
            <>
              <Button type="button" size="icon" variant="ghost" aria-label={status === 'playing' ? 'Pause' : 'Play'} onClick={listen}>
                <PreviewIcon status={status ?? 'paused'} />
              </Button>
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-sm">{song.title}</span>
                <span className="truncate text-xs text-muted-foreground">{song.artists.join(', ')}</span>
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                className="relative shrink-0 cursor-pointer"
                aria-label={status === 'playing' ? 'Pause' : 'Listen'}
                onClick={(event) => {
                  event.stopPropagation()
                  listen()
                }}
              >
                <FoundSongCover song={song} className={trackRowCoverClass} />
                <span
                  className={cn(
                    'absolute inset-0 grid place-items-center rounded-sm bg-black/50 text-white transition-opacity [&_svg]:size-5',
                    !status && 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100',
                  )}
                >
                  <PreviewIcon status={status ?? 'paused'} />
                </span>
              </button>
              <button type="button" className="min-w-0 cursor-pointer text-left">
                <span className={cn('block truncate text-base', status ? trackTitleColor.playing : trackTitleColor.idle)}>
                  {song.title}
                </span>
                <span className={cn('block truncate', trackArtistText)}>{song.artists.join(', ')}</span>
              </button>
            </>
          )}
        </div>
      </td>
      {!playlist && (
        <td className="hidden truncate text-muted-foreground group-hover:text-foreground @min-[560px]/results:block">
          {album || (loading && <span className="skeleton-pulse block h-3 w-3/4 rounded-full" />)}
        </td>
      )}
      <td className="pr-4 text-right text-muted-foreground">
        {song.durationMs === null ? '—' : <TrackDuration durationMs={song.durationMs} className="tabular-nums" />}
      </td>
      <td className="text-right whitespace-nowrap text-muted-foreground tabular-nums">
        <BitratePill value={data?.bitrate ?? song.bitrate} loading={loading} />
      </td>
      {onPick && (
        <td onClick={(event) => event.stopPropagation()}>
          <div className="flex items-center justify-center">
            {tracks.length ? (
              <LibrarySongPreview anchorToDownload tracks={tracks}>
                <LibrarySongBadge>{action}</LibrarySongBadge>
              </LibrarySongPreview>
            ) : (
              action
            )}
          </div>
        </td>
      )}
    </tr>
  )
  return <OnlineQueueMenu location={location} songs={[song]} matches={onPick ? [] : tracks}>{row}</OnlineQueueMenu>
}
