import type { ReactNode } from 'react'
import type { AlbumId } from '@/bindings'
import { CollectionContextMenu } from '@/components/collection-context-menu'

/** Right-click menu of an album card: play it, queue it, pin it. */
export function AlbumMenu({ albumId, children }: { albumId: AlbumId; children: ReactNode }) {
  return <CollectionContextMenu trigger={children} context={{ kind: 'album', id: albumId }} />
}
