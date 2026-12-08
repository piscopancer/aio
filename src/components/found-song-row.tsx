import { LoaderCircleIcon, PauseIcon, PlayIcon } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import type { DownloadView, FoundSong } from '@/bindings'
import { SourceCover } from '@/components/cover'
import { SongDownloadButton } from '@/components/song-download-button'
import { songResultLayout } from '@/components/song-result-skeletons'
import { formatClock } from '@/lib/format'
import { type PreviewStatus, pausePreview, playPreview, usePreview } from '@/lib/preview'
import { cn } from '@/lib/utils'

/** A found song with separate controls for listening, opening the download form, and downloading directly. */
export function FoundSongRow({
  song,
  download,
  downloadAction,
  onPick,
  folder,
  playlistIds,
  compact = false,
  active,
  onHover,
}: Pick<ComponentProps<typeof SongDownloadButton>, 'folder' | 'playlistIds'> & {
  song: FoundSong
  download?: DownloadView | undefined
  downloadAction?: ReactNode
  onPick?: () => void
  compact?: boolean
  active?: boolean
  onHover?: () => void
}) {
  const source = compact ? 'search' : 'dialog'
  const status = usePreview((state) =>
    state.source === source && state.song?.videoUrl === song.videoUrl ? state.status : null,
  )
  const credits = [song.artists.join(', '), compact ? song.album : null]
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

  return (
    <div
      role={compact ? 'option' : undefined}
      aria-selected={active}
      data-active={active}
      onMouseMove={onHover}
      className={cn(
        compact ? songResultLayout.compactRow : songResultLayout.dialogRow,
        'group relative rounded-md',
        onPick === undefined ? 'bg-surface-hover' : 'hover:bg-surface-hover',
        compact && 'data-[active=true]:bg-foreground/10',
        !compact && status !== null && 'sticky top-0 bottom-2 z-20 bg-secondary hover:bg-secondary',
      )}
    >
      <div className="relative z-10 shrink-0">
        <FoundSongCover song={song} className={compact ? songResultLayout.compactCover : songResultLayout.dialogCover} />
        <button
          type="button"
          data-song-preview
          aria-label={status === 'playing' ? 'Pause' : 'Listen'}
          onClick={() => (status === 'playing' ? pausePreview() : void playPreview(song, source))}
          className={cn(
            'absolute inset-0 flex cursor-pointer items-center justify-center bg-black/50 text-white opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [&_svg]:size-5',
            compact ? 'rounded-sm group-data-[active=true]:opacity-100' : 'rounded-md',
            status !== null && 'opacity-100',
          )}
        >
          <PreviewIcon status={status ?? 'paused'} />
        </button>
      </div>
      {onPick === undefined ? (
        <div className={songResultLayout.text}>{text}</div>
      ) : (
        <button
          type="button"
          tabIndex={compact ? -1 : undefined}
          onClick={onPick}
          className={cn(
            songResultLayout.text,
            'cursor-pointer text-left outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-1 focus-visible:after:ring-ring/50',
          )}
        >
          {text}
        </button>
      )}
      <FoundSongColumns song={song} compact={compact} />
      {downloadAction ?? (
        <SongDownloadButton
          song={song}
          download={download}
          {...(folder === undefined ? {} : { folder })}
          {...(playlistIds === undefined ? {} : { playlistIds })}
          className="relative z-10"
        />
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
