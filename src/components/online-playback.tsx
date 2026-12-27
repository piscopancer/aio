import { DownloadIcon, ListEndIcon } from 'lucide-react'
import { type ReactElement, createContext, useContext, useLayoutEffect, useRef } from 'react'
import type { FoundSong, OnlineSong, Track } from '@/bindings'
import { commands } from '@/lib/ipc'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu'
import { LibrarySongPreview } from '@/components/library-song-preview'
import { useSongDownload } from '@/components/song-download-button'
import { foundDownloadRequest } from '@/lib/downloads'
import { PlayControl } from '@/components/play-button'
import type { DownloadInput } from '@/lib/download-dialog-history'
import { reportError } from '@/lib/errors'
import { currentItem, player, usePlayer } from '@/lib/player'

export type OnlineLocation = Omit<OnlineSong, 'song'> & { locate?: DownloadInput['locate'] }
export const OnlineLocation = createContext<OnlineLocation>({
  query: '', source: 'youtubeMusic', tab: 'songs', playlist: null, target: null,
})

function useQueueOnline(location?: OnlineLocation) {
  const context = useContext(OnlineLocation)
  const { query, source, tab, playlist, target } = location ?? context
  return (songs: FoundSong[], play: boolean) => {
    const entries = songs.map(song => ({ song, query, source, tab, playlist, target }))
    void commands.queueOnline(entries, play).catch(reportError)
  }
}

export function useOnlinePlayback(song: FoundSong, location?: OnlineLocation) {
  const queue = useQueueOnline(location)
  const status = usePlayer<'playing' | 'paused' | null>(state => currentItem(state)?.track.online?.song.videoUrl === song.videoUrl
    ? state.isPlaying ? 'playing' : 'paused'
    : null)
  return { status, listen: () => status ? player.toggle() : queue([song], true) }
}

function DownloadMenuItem({ song }: { song: FoundSong }) {
  const { start, starting, download } = useSongDownload(song, true)
  return (
    <ContextMenuItem disabled={starting || download !== undefined} onSelect={() => start(foundDownloadRequest(song))}>
      <DownloadIcon />
      Download
    </ContextMenuItem>
  )
}

export function PlayingOnlineMenu({ online, children }: { online: OnlineSong; children: ReactElement }) {
  return (
    <OnlineLocation.Provider value={online}>
      <OnlineQueueMenu songs={[online.song]} downloadSong={online.song}>
        {children}
      </OnlineQueueMenu>
    </OnlineLocation.Provider>
  )
}

export function OnlineQueueMenu({
  songs,
  children,
  downloadSong,
  location,
  locateRow = false,
  matches,
}: {
  songs: FoundSong[]
  children: ReactElement
  downloadSong?: FoundSong
  location?: OnlineLocation | undefined
  locateRow?: boolean
  matches?: readonly Track[]
}) {
  const queue = useQueueOnline(location)
  const { locate } = useContext(OnlineLocation)
  const ref = useRef<HTMLSpanElement>(null)
  const url = locateRow ? songs[0]?.videoUrl : undefined
  useLayoutEffect(() => {
    if (locate && locate.videoUrl === url) ref.current?.scrollIntoView({ block: 'center' })
  }, [locate, url])
  const trigger = <ContextMenuTrigger asChild ref={ref}>{children}</ContextMenuTrigger>
  return (
    <ContextMenu>
      {matches?.length ? <LibrarySongPreview tracks={matches}>{trigger}</LibrarySongPreview> : trigger}
      <ContextMenuContent>
        <ContextMenuItem disabled={!songs.length} onSelect={() => queue(songs, false)}>
          <ListEndIcon />
          Add to queue
        </ContextMenuItem>
        {downloadSong && <DownloadMenuItem song={downloadSong} />}
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function OnlinePlayButton({ songs }: { songs: FoundSong[] }) {
  const queue = useQueueOnline()
  return <PlayControl type="button" disabled={!songs.length} onClick={() => queue(songs, true)} />
}
