import { useMutation, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import {
  CopyIcon,
  Disc3Icon,
  EllipsisIcon,
  FileAudioIcon,
  FolderOpenIcon,
  InfoIcon,
  ListPlusIcon,
  ListVideoIcon,
  MicVocalIcon,
  PlusIcon,
  Share2Icon,
  Trash2Icon,
} from 'lucide-react'
import { type ReactNode, useState } from 'react'
import type { PlaybackContext, Track } from '@/bindings'
import { GoToArtistMenuItem } from '@/components/artist-menu'
import { ContextMenuPlaybackItems, EditDetailsMenuItem } from '@/components/collection-context-menu'
import { ConfirmationDialogContent } from '@/components/confirmation-dialog-content'
import { Cover, PlaylistArtwork } from '@/components/cover'
import { TrackChaptersDialog } from '@/components/track-chapters-dialog'
import { TrackInfoDialog } from '@/components/track-info-dialog'
import { Button } from '@/components/ui/button'
import { Shortcut } from '@/components/ui/shortcut'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { Dialog } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { CountPill } from '@/components/ui/tab-pills'
import { supportsChapters } from '@/lib/chapters'
import { reportError } from '@/lib/errors'
import { errorContext } from '@/lib/toasts'
import { credit, plural } from '@/lib/format'
import { commands, unwrap } from '@/lib/ipc'
import { currentItem, player, usePlayer } from '@/lib/player'
import { useCreatePlaylist, useOrderedPlaylists } from '@/lib/playlists'
import { EDIT_PLAYING_KEYS, editTrack } from '@/lib/track-editor'
import { mutations, queries } from '@/lib/query'

type TrackMenuProps = { track: Track; context: PlaybackContext }

const submenuItemAlignOffset = -4

/** Right-click menu of a track row. */
export function TrackMenu({
  children,
  selection,
  onRecycle,
  ...props
}: TrackMenuProps & {
  children: ReactNode
  selection?: readonly Track[] | undefined
  onRecycle?: (tracks: readonly Track[]) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const [infoTrack, setInfoTrack] = useState<Track | null>(null)
  const [chapterTrack, setChapterTrack] = useState<Track | null>(null)
  const recycle = (tracks: readonly Track[]) => {
    if (onRecycle === undefined) setConfirming(true)
    else onRecycle(tracks)
  }

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        <ContextMenuContent>
          {selection !== undefined && selection.length > 1 ? (
            <SelectedTrackMenuItems
              tracks={selection}
              context={props.context}
              onRecycle={() => recycle(selection.filter(isPresent))}
            />
          ) : (
            <TrackMenuItems
              {...props}
              onInfo={() => setInfoTrack(props.track)}
              onEditChapters={() => setChapterTrack(props.track)}
              onRecycle={() => recycle([props.track])}
            />
          )}
        </ContextMenuContent>
      </ContextMenu>
      {infoTrack !== null && <TrackInfoDialog track={infoTrack} onClose={() => setInfoTrack(null)} />}
      {chapterTrack !== null && <TrackChaptersDialog track={chapterTrack} onClose={() => setChapterTrack(null)} />}
      {confirming && <RecycleTrackDialog tracks={[props.track]} onClose={() => setConfirming(false)} />}
    </>
  )
}

function RemoveFromPlaylistItem({ onSelect }: { onSelect: () => void }) {
  return (
    <ContextMenuItem onSelect={onSelect}>
      <Trash2Icon />
      Remove from this playlist
    </ContextMenuItem>
  )
}

function RecycleTrackMenuItem({ onSelect }: { onSelect: () => void }) {
  return (
    <ContextMenuItem onSelect={onSelect}>
      <Trash2Icon />
      Delete file
    </ContextMenuItem>
  )
}

function SelectedTrackMenuItems({
  tracks,
  context,
  onRecycle,
}: {
  tracks: readonly Track[]
  context: PlaybackContext
  onRecycle: () => void
}) {
  const { mutate: remove } = useMutation(mutations.removeFromPlaylist())
  const hasFiles = tracks.some(isPresent)

  return (
    <>
      {context.kind === 'playlist' && (
        <RemoveFromPlaylistItem onSelect={() => remove({ id: context.id, trackIds: tracks.map(({ id }) => id) })} />
      )}
      <ShareTracksMenu tracks={tracks} />
      {hasFiles && <RecycleTrackMenuItem onSelect={onRecycle} />}
    </>
  )
}

/** Mounted only while the menu is open, so closed rows run no queries. */
function TrackMenuItems({
  track,
  context,
  onInfo,
  onEditChapters,
  onRecycle,
}: TrackMenuProps & { onInfo: () => void; onEditChapters: () => void; onRecycle: () => void }) {
  const { albumId } = track
  const navigate = useNavigate()
  // one artist is a plain item, several get a submenu to pick from
  const soleArtist = track.artists.length === 1 ? track.artists[0] : undefined
  const playlists = useOrderedPlaylists()
  const { data: holding = [] } = useQuery(queries.playlistsWithTrack(track.id))
  // the pictures of the artists to pick from, which only the submenu of several shows
  const { data: artistCovers } = useQuery({
    ...queries.artists(),
    enabled: track.artists.length > 1,
    select: (artists) => new Map(artists.map(({ id, cover }) => [id, cover])),
  })
  const addToPlaylist = useMutation(mutations.addToPlaylist())
  const removeFromPlaylist = useMutation(mutations.removeFromPlaylist())
  const createPlaylist = useCreatePlaylist()
  const trackIds = [track.id]
  const removeItem = context.kind === 'playlist' && (
    <RemoveFromPlaylistItem onSelect={() => removeFromPlaylist.mutate({ id: context.id, trackIds })} />
  )

  // a song that cannot be played can only leave the playlist that still lists it
  if (track.presence !== 'present') return removeItem
  return (
    <>
      <ContextMenuPlaybackItems
        onPlay={() => player.play(context, track.id)}
        onEnqueue={() => player.enqueue(trackIds)}
      />
      <ContextMenuSub>
        <ContextMenuSubTrigger>
          <ListPlusIcon />
          Add to playlist
        </ContextMenuSubTrigger>
        <ContextMenuSubContent className="max-h-80" alignOffset={submenuItemAlignOffset}>
          <ContextMenuItem
            onSelect={async () => {
              const { id, name } = await createPlaylist()
              addToPlaylist.mutate({ id, name, trackIds })
            }}
          >
            {/* a blank playlist cover with a plus on its corner, lined up with the covers of the playlists below */}
            <span className="relative -my-1">
              <Cover src={null} kind="playlist" className="size-7 rounded-sm" />
              <PlusIcon className="absolute -right-0.5 -bottom-0.5 size-3 rounded-full bg-muted-foreground p-px text-background" />
            </span>
            New playlist
          </ContextMenuItem>
          {playlists.length > 0 && <ContextMenuSeparator />}
          {playlists.map((playlist) => (
            // a playlist that already holds the song is shown greyed out, as there is nothing to add
            <ContextMenuItem
              key={playlist.id}
              disabled={holding.includes(playlist.id)}
              onSelect={() => addToPlaylist.mutate({ id: playlist.id, name: playlist.name, trackIds })}
            >
              <PlaylistArtwork playlist={playlist} className="-my-1 size-7 rounded-sm" />
              <span className="max-w-64 truncate">{playlist.name}</span>
            </ContextMenuItem>
          ))}
        </ContextMenuSubContent>
      </ContextMenuSub>
      {removeItem}
      {/* a song credited to nobody and on no album has nowhere to go, so the group and its separator are left out */}
      {(track.artists.length > 0 || albumId !== null) && (
        <>
          <ContextMenuSeparator />
          {soleArtist !== undefined ? (
            <GoToArtistMenuItem artistId={soleArtist.id} />
          ) : (
            track.artists.length > 1 && (
              <ContextMenuSub>
                <ContextMenuSubTrigger>
                  <MicVocalIcon />
                  Go to artist
                </ContextMenuSubTrigger>
                <ContextMenuSubContent>
                  {track.artists.map((artist) => (
                    <ContextMenuItem
                      key={artist.id}
                      onSelect={() => navigate({ to: '/artists/$artistId', params: { artistId: artist.id } })}
                    >
                      <Cover src={artistCovers?.get(artist.id) ?? null} kind="artist" className="-my-1 size-7" />
                      <span className="max-w-64 truncate">{artist.name}</span>
                    </ContextMenuItem>
                  ))}
                </ContextMenuSubContent>
              </ContextMenuSub>
            )
          )}
          {albumId !== null && (
            <ContextMenuItem onSelect={() => navigate({ to: '/albums/$albumId', params: { albumId } })}>
              <Disc3Icon />
              Go to album
            </ContextMenuItem>
          )}
        </>
      )}
      <ContextMenuSeparator />
      <ShareTracksMenu tracks={[track]} />
      <ContextMenuItem onSelect={() => void revealItemInDir(track.path)}>
        <FolderOpenIcon />
        Show in Explorer
      </ContextMenuItem>
      <ContextMenuItem onSelect={onInfo}>
        <InfoIcon />
        Info
      </ContextMenuItem>
      <EditDetailsItem track={track} />
      {supportsChapters(track.path) && <EditChaptersMenuItem onSelect={onEditChapters} />}
      <RecycleTrackMenuItem onSelect={onRecycle} />
    </>
  )
}

export function EditChaptersMenuItem({ onSelect }: { onSelect: () => void }) {
  return (
    <ContextMenuItem onSelect={onSelect}>
      <ListVideoIcon />
      Edit chapters
    </ContextMenuItem>
  )
}

export function RecycleTrackDialog({
  tracks,
  onClose,
  restoreFocus,
}: {
  tracks: readonly Track[]
  onClose: () => void
  restoreFocus?: () => void
}) {
  const recycle = useMutation({ mutationFn: () => unwrap(commands.recycleTrackFiles(tracks.map(({ id }) => id))) })
  const count = tracks.length

  return (
    <Dialog open onOpenChange={onClose}>
      <ConfirmationDialogContent
        title={`Move ${count === 1 ? 'song' : 'songs'} to Recycle Bin?`}
        action="Move to Recycle Bin"
        pending={recycle.isPending}
        onConfirm={() => recycle.mutate(undefined, { onSuccess: onClose })}
        onCloseAutoFocus={(event) => {
          if (restoreFocus === undefined) return
          event.preventDefault()
          restoreFocus()
        }}
      >
        <span className="font-semibold text-foreground">{count === 1 ? tracks[0]?.title : plural(count, 'song')}</span>{' '}
        will be moved to the Recycle Bin.
      </ConfirmationDialogContent>
    </Dialog>
  )
}

const isPresent = (track: Track) => track.presence === 'present'

export function copyTrackFiles(tracks: readonly Track[]) {
  const ids = tracks.filter(isPresent).map(({ id }) => id)
  if (ids.length === 0) return
  void unwrap(commands.copyTrackFiles(ids)).catch((error: unknown) =>
    reportError(error, errorContext.files(ids.length)),
  )
}

type ShareTracksProps = { tracks: readonly Track[] }

function ShareTracksMenu({ tracks, dropdown = false }: ShareTracksProps & { dropdown?: boolean }) {
  const Sub = dropdown ? DropdownMenuSub : ContextMenuSub
  const Trigger = dropdown ? DropdownMenuSubTrigger : ContextMenuSubTrigger
  const Content = dropdown ? DropdownMenuSubContent : ContextMenuSubContent
  const Item = dropdown ? DropdownMenuItem : ContextMenuItem
  const copyText = () => {
    const text = tracks
      .map((track) => {
        const artists = credit(track.artists)
        return artists === '' ? track.title : `${artists} — ${track.title}`
      })
      .join('\n')
    const context = errorContext.titles(tracks.length)
    void writeText(text).catch((error: unknown) => reportError(error, context))
  }

  return (
    <Sub>
      <Trigger>
        <Share2Icon />
        Share
        {!dropdown && tracks.length > 1 && (
          <span className="flex flex-1 justify-end">
            <CountPill count={tracks.length} />
          </span>
        )}
      </Trigger>
      <Content {...(!dropdown && { alignOffset: submenuItemAlignOffset })}>
        <Item disabled={tracks.length === 0} onSelect={copyText}>
          <CopyIcon />
          Copy title and artist
        </Item>
        <Item disabled={!tracks.some(isPresent)} onSelect={() => copyTrackFiles(tracks)}>
          <FileAudioIcon />
          Copy as file
        </Item>
      </Content>
    </Sub>
  )
}

export function PageHeaderTrackMenu({
  title,
  tracks,
  onEdit,
  children,
}: ShareTracksProps & { title: string; onEdit?: () => void; children?: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={`More options for ${title}`} className="size-10">
          <EllipsisIcon className="size-7" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {onEdit !== undefined && <EditDetailsMenuItem Item={DropdownMenuItem} onSelect={onEdit} />}
        <ShareTracksMenu tracks={tracks} dropdown />
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Opens the song's details dialog, naming the shortcut that does the same when the song is the one playing. */
function EditDetailsItem({ track }: { track: Track }) {
  const playing = usePlayer((state) => currentItem(state)?.track.id === track.id)
  return (
    <EditDetailsMenuItem onSelect={() => editTrack(track)}>
      {playing && <Shortcut keys={EDIT_PLAYING_KEYS} className="ml-auto" />}
    </EditDetailsMenuItem>
  )
}
