import { ListEndIcon, PencilIcon, PlayIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { PinTarget } from '@/bindings'
import { PinMenuItem } from '@/components/pin-controls'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import type { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { player } from '@/lib/player'
import { queries, queryClient } from '@/lib/query'

const playLabels = { album: 'Play album', artist: 'Play artist', playlist: 'Play' } satisfies Record<PinTarget['kind'], string>

export function EditDetailsMenuItem({
  Item = ContextMenuItem,
  onSelect,
  children,
}: { Item?: typeof ContextMenuItem | typeof DropdownMenuItem; onSelect: () => void; children?: ReactNode }) {
  return (
    <Item onSelect={onSelect}>
      <PencilIcon />
      Edit details
      {children}
    </Item>
  )
}

export function ContextMenuPlaybackItems({
  playLabel = 'Play',
  disabled = false,
  onPlay,
  onEnqueue,
}: {
  playLabel?: string
  disabled?: boolean
  onPlay: () => void
  onEnqueue: () => void
}) {
  return (
    <>
      <ContextMenuItem disabled={disabled} onSelect={onPlay}>
        <PlayIcon />
        {playLabel}
      </ContextMenuItem>
      <ContextMenuItem disabled={disabled} onSelect={onEnqueue}>
        <ListEndIcon />
        Add to queue
      </ContextMenuItem>
    </>
  )
}

export function CollectionContextMenu({
  trigger,
  context,
  disabled = false,
  nested = false,
  beforePin,
  children,
}: {
  trigger: ReactNode
  context: PinTarget
  disabled?: boolean
  nested?: boolean
  beforePin?: ReactNode
  children?: ReactNode
}) {
  const load = () => {
    switch (context.kind) {
      case 'album':
        return queryClient.fetchQuery(queries.album(context.id))
      case 'artist':
        return queryClient.fetchQuery(queries.artist(context.id))
      case 'playlist':
        return queryClient.fetchQuery(queries.playlist(context.id))
      default:
        return context satisfies never
    }
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild onContextMenu={nested ? (event) => event.stopPropagation() : undefined}>
        {trigger}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuPlaybackItems
          playLabel={playLabels[context.kind]}
          disabled={disabled}
          onPlay={() => player.play(context)}
          onEnqueue={async () => {
            const { tracks } = await load()
            player.enqueue(tracks.map((track) => track.id))
          }}
        />
        {beforePin}
        <ContextMenuSeparator />
        <PinMenuItem target={context} />
        {children}
      </ContextMenuContent>
    </ContextMenu>
  )
}
