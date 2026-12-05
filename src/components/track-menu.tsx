import { useMutation, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import {
  CopyIcon,
  Disc3Icon,
  FileAudioIcon,
  FolderOpenIcon,
  ListEndIcon,
  ListPlusIcon,
  MicVocalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Share2Icon,
  Trash2Icon,
} from 'lucide-react'
import { type ReactNode, useState } from 'react'
import type { PlaybackContext, Track } from '@/bindings'
import { Cover } from '@/components/cover'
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
import { reportError } from '@/lib/errors'
import { credit } from '@/lib/format'
import { commands, unwrap } from '@/lib/ipc'
import { currentItem, player, usePlayer } from '@/lib/player'
import { useCreatePlaylist, useOrderedPlaylists } from '@/lib/playlists'
import { EDIT_PLAYING_KEYS, editTrack } from '@/lib/track-editor'
import { mutations, queries } from '@/lib/query'

type TrackMenuProps = { track: Track; context: PlaybackContext }

/** Right-click menu of a track row. */
export function TrackMenu({ children, ...props }: TrackMenuProps & { children: ReactNode }) {
  const [confirming, setConfirming] = useState(false)
  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        <ContextMenuContent>
          <TrackMenuItems {...props} onRecycle={() => setConfirming(true)} />
        </ContextMenuContent>
      </ContextMenu>
      {confirming && <RecycleTrackDialog track={props.track} onClose={() => setConfirming(false)} />}
    </>
  )
}

/** Mounted only while the menu is open, so closed rows run no queries. */
function TrackMenuItems({ track, context, onRecycle }: TrackMenuProps & { onRecycle: () => void }) {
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
        <ContextMenuSubContent className="max-h-80">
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
          {playlists.map(({ id, name, cover }) => (
            // a playlist that already holds the song is shown greyed out, as there is nothing to add
            <ContextMenuItem
              key={id}
              disabled={holding.includes(id)}
              onSelect={() => addToPlaylist.mutate({ id, name, trackIds })}
            >
              <Cover src={cover} kind="playlist" className="-my-1 size-7 rounded-sm" />
              <span className="max-w-64 truncate">{name}</span>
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
      <ShareTrackMenu track={track} />
      <ContextMenuItem onSelect={() => void revealItemInDir(track.path)}>
        <FolderOpenIcon />
        Show in Explorer
      </ContextMenuItem>
      <EditDetailsItem track={track} />
      <ContextMenuItem onSelect={onRecycle}>
        <Trash2Icon />
        Delete file
      </ContextMenuItem>
    </>
  )
}

function RecycleTrackDialog({ track, onClose }: { track: Track; onClose: () => void }) {
  const recycle = useMutation({ mutationFn: () => unwrap(commands.recycleTrackFile(track.id)) })

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Move song to Recycle Bin?</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogDescription>
            <span className="font-semibold text-foreground">{track.title}</span> will be moved to the Recycle Bin.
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

function ShareTrackMenu({ track }: { track: Track }) {
  const artists = credit(track.artists)
  const text = artists === '' ? track.title : `${artists} — ${track.title}`

  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <Share2Icon />
        Share
      </ContextMenuSubTrigger>
      <ContextMenuSubContent>
        <ContextMenuItem
          onSelect={() =>
            void writeText(text).catch((error: unknown) => reportError(error, 'Copying the song title and artist'))
          }
        >
          <CopyIcon />
          Copy title and artist
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() =>
            void unwrap(commands.copyTrackFile(track.id)).catch((error: unknown) =>
              reportError(error, 'Copying the song file'),
            )
          }
        >
          <FileAudioIcon />
          Copy as file
        </ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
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
