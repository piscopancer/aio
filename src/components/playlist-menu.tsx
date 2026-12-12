import { Trash2Icon } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import type { Playlist } from '@/bindings'
import { CollectionContextMenu, EditDetailsMenuItem } from '@/components/collection-context-menu'
import { type PlaylistDialog, PlaylistDialogs } from '@/components/playlist-dialogs'
import { ContextMenuItem } from '@/components/ui/context-menu'

/** Right-click menu of a playlist entry, with its rename and delete dialogs; it wins over the menu of the column the entry sits in. */
export function PlaylistMenu({ playlist, children }: { playlist: Playlist; children: ReactNode }) {
  const [dialog, setDialog] = useState<PlaylistDialog>(null)
  return (
    <>
      <CollectionContextMenu
        trigger={children}
        context={{ kind: 'playlist', id: playlist.id }}
        disabled={playlist.trackCount === 0}
        nested
      >
        <EditDetailsMenuItem onSelect={() => setDialog('edit')} />
        <ContextMenuItem onSelect={() => setDialog('delete')}>
          <Trash2Icon />
          Delete
        </ContextMenuItem>
      </CollectionContextMenu>
      <PlaylistDialogs playlist={playlist} open={dialog} onClose={() => setDialog(null)} />
    </>
  )
}
