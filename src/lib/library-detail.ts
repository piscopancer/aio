import { redirect, useNavigate, useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import type { AlbumId, ArtistId } from '@/bindings'
import { type LibraryDetailKind, isMissingLibraryDetail } from '@/lib/ipc'
import { invalidateLibrary, queries, queryClient } from '@/lib/query'

export async function loadLibraryDetail<T>(kind: LibraryDetailKind, load: () => Promise<T>) {
  try {
    return await load()
  } catch (error) {
    if (isMissingLibraryDetail(error, kind)) throw redirect({ to: '/', replace: true })
    throw error
  }
}

/** A delayed close belongs to the item whose editor started the operation. */
export function useLibraryDetailEditor(id: AlbumId | ArtistId) {
  const [editingId, setEditingId] = useState<typeof id | null>(null)
  return {
    editing: editingId === id,
    openEditor: () => setEditingId(id),
    closeEditor: () => setEditingId((current) => (current === id ? null : current)),
  }
}

type EditedDetail =
  | { kind: 'album'; previousId: AlbumId; id: AlbumId }
  | { kind: 'artist'; previousId: ArtistId; id: ArtistId }

export function useCompleteLibraryEdit(onClose: () => void) {
  const navigate = useNavigate()
  const router = useRouter()

  return async (detail: EditedDetail) => {
    onClose()
    try {
      if (detail.id === detail.previousId) return

      const onSourcePage = router.state.matches.some((match) =>
        detail.kind === 'album'
          ? match.routeId === '/albums/$albumId' && match.params.albumId === detail.previousId
          : match.routeId === '/artists/$artistId' && match.params.artistId === detail.previousId,
      )
      if (onSourcePage) {
        if (detail.kind === 'album') {
          await navigate({ to: '/albums/$albumId', params: { albumId: detail.id }, replace: true })
        } else {
          await navigate({ to: '/artists/$artistId', params: { artistId: detail.id }, replace: true })
        }
      }

      if (detail.kind === 'album') queryClient.removeQueries(queries.album(detail.previousId))
      else queryClient.removeQueries(queries.artist(detail.previousId))
    } finally {
      await invalidateLibrary()
    }
  }
}
