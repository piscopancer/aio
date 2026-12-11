import { useMutation, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import {
  CopyIcon,
  Disc3Icon,
  FileAudioIcon,
  FolderOpenIcon,
  InfoIcon,
  ListEndIcon,
  ListPlusIcon,
  ListVideoIcon,
  MicVocalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Share2Icon,
  Trash2Icon,
} from 'lucide-react'
import { type ReactNode, useState } from 'react'
import type { PlaybackContext, Track } from '@/bindings'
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
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu'
import { supportsChapters } from '@/lib/chapters'
import { reportError } from '@/lib/errors'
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
        <ContextMenuItem onSelect={() => remove({ id: context.id, trackIds: tracks.map(({ id }) => id) })}>
          <Trash2Icon />
          Remove from this playlist
        </ContextMenuItem>
      )}
      <ShareTrackMenu tracks={tracks} />
      {hasFiles && (
        <ContextMenuItem onSelect={onRecycle}>
          <Trash2Icon />
          Delete file
        </ContextMenuItem>
      )}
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

  // a song that cannot be played can only leave the playlist that still lists it
  if (track.presence !== 'present')
    return (
      context.kind === 'playlist' && (
        <ContextMenuItem onSelect={() => removeFromPlaylist.mutate({ id: context.id, trackIds })}>
          <Trash2Icon />
          Remove from this playlist
        </ContextMenuItem>
      )
    )
  return (
    <>
      <ContextMenuItem onSelect={() => player.play(context, track.id)}>
        <PlayIcon />
        Play
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => player.enqueue(trackIds)}>
        <ListEndIcon />
        Add to queue
      </ContextMenuItem>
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
      {context.kind === 'playlist' && (
        <ContextMenuItem onSelect={() => removeFromPlaylist.mutate({ id: context.id, trackIds })}>
          <Trash2Icon />
          Remove from this playlist
        </ContextMenuItem>
      )}
      {/* a song credited to nobody and on no album has nowhere to go, so the group and its separator are left out */}
      {(track.artists.length > 0 || albumId !== null) && (
        <>
          <ContextMenuSeparator />
          {soleArtist !== undefined ? (
            <ContextMenuItem
              onSelect={() => navigate({ to: '/artists/$artistId', params: { artistId: soleArtist.id } })}
            >
              <MicVocalIcon />
              Go to artist
            </ContextMenuItem>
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
      <ShareTrackMenu tracks={[track]} />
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
      <ContextMenuItem onSelect={onRecycle}>
        <Trash2Icon />
        Delete file
      </ContextMenuItem>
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
      <DialogContent
        onCloseAutoFocus={(event) => {
          if (restoreFocus === undefined) return
          event.preventDefault()
          restoreFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle>Move {count === 1 ? 'song' : 'songs'} to Recycle Bin?</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogDescription>
            <span className="font-semibold text-foreground">
              {count === 1 ? tracks[0]?.title : plural(count, 'song')}
            </span>{' '}
            will be moved to the Recycle Bin.
          </DialogDescription>
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button
            variant="destructive"
            disabled={recycle.isPending}
            onClick={() => recycle.mutate(undefined, { onSuccess: onClose })}
          >
            Move to Recycle Bin
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const isPresent = (track: Track) => track.presence === 'present'

export function copyTrackFiles(tracks: readonly Track[]) {
  const ids = tracks.filter(isPresent).map(({ id }) => id)
  if (ids.length === 0) return
  void unwrap(commands.copyTrackFiles(ids)).catch((error: unknown) =>
    reportError(error, ids.length === 1 ? 'Copying the song file' : 'Copying the song files'),
  )
}

type ShareTracksProps = { tracks: readonly Track[] }

function ShareTrackItems({ tracks, Item }: ShareTracksProps & { Item: typeof ContextMenuItem | typeof DropdownMenuItem }) {
  const copyText = () => {
    const text = tracks
      .map((track) => {
        const artists = credit(track.artists)
        return artists === '' ? track.title : `${artists} — ${track.title}`
      })
      .join('\n')
    const context = tracks.length === 1 ? 'Copying the song title and artist' : 'Copying song titles and artists'
    void writeText(text).catch((error: unknown) => reportError(error, context))
  }

  return (
    <>
      <Item disabled={tracks.length === 0} onSelect={copyText}>
        <CopyIcon />
        Copy title and artist
      </Item>
      <Item disabled={!tracks.some(isPresent)} onSelect={() => copyTrackFiles(tracks)}>
        <FileAudioIcon />
        Copy as file
      </Item>
    </>
  )
}

function ShareTrackMenu({ tracks }: ShareTracksProps) {
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <Share2Icon />
        Share
      </ContextMenuSubTrigger>
      <ContextMenuSubContent alignOffset={submenuItemAlignOffset}>
        <ShareTrackItems tracks={tracks} Item={ContextMenuItem} />
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}

export function ShareTracksDropdown({ tracks }: ShareTracksProps) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Share2Icon />
        Share
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <ShareTrackItems tracks={tracks} Item={DropdownMenuItem} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** Opens the song's details dialog, naming the shortcut that does the same when the song is the one playing. */
function EditDetailsItem({ track }: { track: Track }) {
  const playing = usePlayer((state) => currentItem(state)?.track.id === track.id)
  return (
    <ContextMenuItem onSelect={() => editTrack(track)}>
      <PencilIcon />
      Edit details
      {playing && <Shortcut keys={EDIT_PLAYING_KEYS} className="ml-auto" />}
    </ContextMenuItem>
  )
}
