import { LoaderCircleIcon, PauseIcon, PlayIcon } from 'lucide-react'
import type { ComponentProps, MouseEvent, ReactNode } from 'react'
import type { FoundSong, Track } from '@/bindings'
import { Cover, SourceCover } from '@/components/cover'
import { LibrarySongBadge, LibrarySongPreview, likelyLibraryRowClass } from '@/components/library-song-preview'
import { SongDownloadButton } from '@/components/song-download-button'
import { songResultLayout } from '@/components/song-result-skeletons'
import {
  playlistPickerColumns,
  selectedTrackRowClass,
  trackRowCoverClass,
  trackRowStyle,
} from '@/components/track-row-layout'
import { AddedTime } from '@/components/track-table-cells'
import { credit, formatClock } from '@/lib/format'
import { type PreviewStatus, pausePreview, playPlaylistSongPreview, playPreview, usePreview } from '@/lib/preview'
import { cn } from '@/lib/utils'

/** A found song with separate controls for listening, opening the download form, and downloading directly. */
export function FoundSongRow({
  song,
  downloadAction,
  onPick,
  folder,
  playlistIds,
  compact = false,
  matchLibraryRowSize = false,
  active,
  onHover,
  libraryMatches,
  showLibraryPreview = true,
  onLocateMatch,
}: Pick<ComponentProps<typeof SongDownloadButton>, 'folder' | 'playlistIds'> & {
  song: FoundSong
  downloadAction?: ReactNode
  onPick?: () => void
  compact?: boolean
  matchLibraryRowSize?: boolean
  active?: boolean
  onHover?: () => void
  libraryMatches?: readonly Track[]
  showLibraryPreview?: boolean
  onLocateMatch?: () => void
}) {
  const source = compact ? 'search' : 'dialog'
  const status = usePreview(({ selection, status }) =>
    selection?.source === source && selection.song.videoUrl === song.videoUrl ? status : null,
  )
  const hoverMatches = showLibraryPreview && libraryMatches?.length ? libraryMatches : undefined
  const action = downloadAction ?? (
    <SongDownloadButton
      song={song}
      activeDownloadsOnly={compact}
      showDownloadHint={hoverMatches === undefined}
      {...(folder === undefined ? {} : { folder })}
      {...(playlistIds === undefined ? {} : { playlistIds })}
      className="relative z-10"
    />
  )
  const badgedAction = <LibrarySongBadge>{action}</LibrarySongBadge>
  return (
    <SongResultRow
      song={song}
      artist={song.artists.join(', ')}
      cover={
        <FoundSongCover
          song={song}
          className={compact || matchLibraryRowSize ? trackRowCoverClass : songResultLayout.dialogCover}
        />
      }
      status={status}
      onListen={() => (status === 'playing' ? pausePreview() : void playPreview(song, source))}
      onPick={onPick}
      compact={compact}
      matchLibraryRowSize={matchLibraryRowSize}
      active={active}
      onHover={onHover}
      className={hoverMatches === undefined ? undefined : likelyLibraryRowClass}
      action={
        hoverMatches !== undefined ? (
          <LibrarySongPreview anchorToDownload tracks={hoverMatches} onLocate={onLocateMatch}>
            {badgedAction}
          </LibrarySongPreview>
        ) : libraryMatches?.length ? badgedAction : action
      }
    />
  )
}

export function PlaylistSongResultRow({
  track,
  selected,
  position,
  now,
  onPick,
  disabled,
  className,
}: {
  track: Track
  selected: boolean
  position: number
  now: number
  onPick: (event: MouseEvent<HTMLDivElement>) => void
  disabled: boolean
  className?: string
}) {
  const status = usePreview(({ selection: preview, status }) =>
    preview?.source === 'playlist-picker' && preview.trackId === track.id ? status : null,
  )
  return (
    <SongResultRow
      song={track}
      artist={credit(track.artists)}
      cover={<Cover src={track.cover} kind="track" className={trackRowCoverClass} />}
      status={status}
      onListen={() => (status === 'playing' ? pausePreview() : void playPlaylistSongPreview(track.id))}
      table={{
        selected,
        position,
        onPick,
        disabled,
        added: track.fileCreatedAt === null ? null : <AddedTime timestamp={track.fileCreatedAt} now={now} />,
      }}
      compact
      className={className}
    />
  )
}

function SongResultRow({
  song,
  artist,
  cover,
  status,
  onListen,
  onPick,
  compact,
  matchLibraryRowSize = false,
  active,
  onHover,
  className,
  table,
  action,
}: {
  song: Pick<FoundSong, 'title' | 'album' | 'durationMs'>
  artist: string
  cover: ReactNode
  status: PreviewStatus | null
  onListen: () => void
  onPick?: (() => void) | undefined
  compact: boolean
  matchLibraryRowSize?: boolean
  active?: boolean | undefined
  onHover?: (() => void) | undefined
  className?: string | undefined
  table?: {
    selected: boolean
    position: number
    onPick: (event: MouseEvent<HTMLDivElement>) => void
    disabled: boolean
    added: ReactNode
  }
  action?: ReactNode
}) {
  const credits = [artist, compact && table === undefined ? song.album : null]
    .filter((part) => part !== null && part !== '')
    .join(' · ')
  const text = (
    <>
      <span className={cn(songResultLayout.title, 'truncate font-medium', status !== null && 'text-primary')}>
        {song.title}
      </span>
      {credits !== '' && (
        <span className={cn(songResultLayout.subtitle, 'truncate text-muted-foreground')}>{credits}</span>
      )}
    </>
  )
  const title = (
    <>
      <div className="relative z-10 shrink-0">
        {cover}
        <button
          type="button"
          data-song-preview
          aria-label={status === 'playing' ? 'Pause' : 'Listen'}
          onClick={(event) => {
            if (table !== undefined) event.stopPropagation()
            onListen()
          }}
          className={cn(
            'absolute inset-0 flex cursor-pointer items-center justify-center bg-black/50 text-white opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [&_svg]:size-5',
            compact || matchLibraryRowSize ? 'rounded-sm' : 'rounded-md',
            compact && 'group-data-[active=true]:opacity-100',
            status !== null && 'opacity-100',
          )}
        >
          <PreviewIcon status={status ?? 'paused'} />
        </button>
      </div>
      {onPick === undefined && table === undefined ? (
        <div className={songResultLayout.text}>{text}</div>
      ) : (
        <button
          type="button"
          tabIndex={compact && table === undefined ? -1 : undefined}
          aria-pressed={table?.selected}
          disabled={table?.disabled}
          onClick={onPick}
          className={cn(
            songResultLayout.text,
            'cursor-pointer text-left outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-1 focus-visible:after:ring-ring/50',
          )}
        >
          {text}
        </button>
      )}
    </>
  )
  const rowClass = matchLibraryRowSize ? songResultLayout.libraryRow : songResultLayout.dialogRow
  return (
    <div
      role={table !== undefined ? 'row' : compact ? 'option' : undefined}
      aria-rowindex={table === undefined ? undefined : table.position + 1}
      aria-selected={active}
      data-active={active}
      onClick={table?.disabled ? undefined : table?.onPick}
      onMouseMove={onHover}
      style={!compact && matchLibraryRowSize ? trackRowStyle : undefined}
      className={cn(
        compact ? songResultLayout.compactRow : rowClass,
        table !== undefined && cn('grid', playlistPickerColumns),
        'group relative rounded-md',
        table === undefined && (onPick === undefined ? 'bg-surface-hover' : 'hover:bg-surface-hover'),
        table !== undefined && 'hover:bg-foreground/10',
        table?.selected && selectedTrackRowClass,
        className,
        compact && 'data-[active=true]:bg-foreground/10',
        !compact && status !== null && 'sticky top-0 bottom-2 z-20 bg-secondary hover:bg-secondary',
      )}
    >
      {table !== undefined && (
        <span role="cell" className="text-center text-sm text-muted-foreground tabular-nums">
          {table.position}
        </span>
      )}
      {table === undefined ? (
        title
      ) : (
        <div role="cell" className="flex min-w-0 items-center gap-3">
          {title}
        </div>
      )}
      {table === undefined ? (
        <>
          <FoundSongColumns song={song} compact={compact} />
          {action}
        </>
      ) : (
        <>
          <span role="cell" className="truncate text-sm text-muted-foreground">
            {song.album}
          </span>
          <span role="cell" className="pr-4 text-right text-sm text-muted-foreground tabular-nums">
            {song.durationMs === null ? null : formatClock(song.durationMs)}
          </span>
          <div role="cell" className="relative z-10 min-w-0">
            {table.added}
          </div>
        </>
      )}
    </div>
  )
}

export function FoundSongColumns({
  song,
  compact = false,
}: {
  song: Pick<FoundSong, 'album' | 'durationMs'>
  compact?: boolean
}) {
  const duration = song.durationMs === null ? null : formatClock(song.durationMs)
  return (
    <>
      {!compact && <span className={cn(songResultLayout.album, 'text-muted-foreground')}>{song.album}</span>}
      {(!compact || duration !== null) && (
        <span className={cn(songResultLayout.duration, !compact && songResultLayout.durationColumn, 'text-muted-foreground')}>
          {duration}
        </span>
      )}
    </>
  )
}

export function FoundSongCover({ song, className }: { song: FoundSong; className?: string }) {
  return <SourceCover source={song.cover && { kind: 'web', url: song.cover.thumb }} className={className} />
}

export function PreviewIcon({ status }: { status: PreviewStatus }) {
  switch (status) {
    case 'loading':
      return <LoaderCircleIcon className="animate-spin" />
    case 'playing':
      return <PauseIcon className="fill-current" />
    case 'paused':
      return <PlayIcon className="fill-current" />
    default:
      return status satisfies never
  }
}
