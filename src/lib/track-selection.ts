import { useCallback, useState } from 'react'
import type { TrackId } from '@/bindings'

type TrackSelection = { ids: ReadonlySet<TrackId>; anchor: TrackId | null }
type TrackRows = readonly { item: { id: TrackId } }[]
type SelectionEvent = Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'type'>

const emptyTrackSelection: TrackSelection = { ids: new Set(), anchor: null }
const singleTrackSelection = (id: TrackId): TrackSelection => ({ ids: new Set([id]), anchor: id })

function selectTrack(
  previous: TrackSelection,
  rows: TrackRows,
  id: TrackId,
  { ctrlKey, metaKey, shiftKey, type }: SelectionEvent,
): TrackSelection {
  const toggle = ctrlKey || metaKey

  if (type === 'contextmenu') {
    return previous.ids.has(id) ? previous : singleTrackSelection(id)
  }
  if (shiftKey) {
    const anchor = rows.findIndex(({ item }) => item.id === previous.anchor)
    const target = rows.findIndex(({ item }) => item.id === id)
    if (anchor >= 0 && target >= 0) {
      const ids = new Set(toggle ? previous.ids : undefined)
      for (const { item } of rows.slice(Math.min(anchor, target), Math.max(anchor, target) + 1)) {
        ids.add(item.id)
      }
      return { ids, anchor: previous.anchor }
    }
  }
  if (toggle) {
    const ids = new Set(previous.ids)
    if (ids.has(id)) ids.delete(id)
    else ids.add(id)
    return { ids, anchor: id }
  }
  return singleTrackSelection(id)
}

export function useTrackSelection(rows: TrackRows) {
  const [selection, setSelection] = useState(emptyTrackSelection)
  const select = useCallback(
    (id: TrackId, event: SelectionEvent) => setSelection((previous) => selectTrack(previous, rows, id, event)),
    [rows],
  )
  const selectOnly = useCallback((id: TrackId) => setSelection(singleTrackSelection(id)), [])
  return {
    selected: selection.ids,
    select,
    selectOnly,
    selectAll: () => setSelection({ ids: new Set(rows.map(({ item }) => item.id)), anchor: rows[0]?.item.id ?? null }),
    clear: () => setSelection(emptyTrackSelection),
  }
}
