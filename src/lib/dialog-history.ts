import { type HistoryState, useRouter } from '@tanstack/react-router'
import { useCallback, useSyncExternalStore } from 'react'
import { create } from 'zustand'

type DialogEntry = { kind: string; id: string }
type DialogHistoryState = HistoryState & { dialog: DialogEntry }

function dialogEntryId(state: HistoryState, kind: string) {
  if (!('dialog' in state)) return undefined
  const entry = state.dialog
  if (typeof entry !== 'object' || entry === null || !('kind' in entry) || entry.kind !== kind) return undefined
  return 'id' in entry && typeof entry.id === 'string' ? entry.id : undefined
}

/** Keeps each dialog view with its history entry and closes nested views together. */
export function createDialogHistory<View extends object>(kind: string) {
  const useViews = create<ReadonlyMap<string, View>>()(() => new Map())
  const parents = new Map<string, { root: string; depth: number }>()
  const lastByTrigger = new Map<string | undefined, string>()

  function useOpen() {
    const { history } = useRouter()
    return useCallback(
      (initialize: (previous: View | undefined, active: boolean) => View, triggerId?: string, newEntry = false) => {
        const { href, state } = history.location
        const currentId = newEntry ? undefined : dialogEntryId(state, kind)
        const id = currentId ?? crypto.randomUUID()
        const views = useViews.getState()
        const previousId = currentId ?? lastByTrigger.get(triggerId)
        const previous = previousId === undefined ? undefined : views.get(previousId)
        const view = initialize(previous, currentId !== undefined)
        if (view !== previous || currentId === undefined) useViews.setState(new Map(views).set(id, view), true)
        if (currentId !== undefined) return

        lastByTrigger.set(triggerId, id)
        const next: DialogHistoryState = { ...state, dialog: { kind, id } }
        history.push(href, next)
      },
      [history],
    )
  }

  function useView() {
    const { history } = useRouter()
    const getId = useCallback(() => dialogEntryId(history.location.state, kind), [history])
    const id = useSyncExternalStore(history.subscribe, getId)
    const view = useViews((views) => (id === undefined ? undefined : views.get(id)))
    const close = useCallback(() => {
      if (id !== undefined && getId() === id) {
        const depth = parents.get(id)?.depth ?? 0
        if (depth) history.go(-depth - 1)
        else history.back()
      }
    }, [getId, history, id])
    const update = useCallback(
      (change: (view: View) => View) => {
        if (id === undefined) return
        const views = useViews.getState()
        const current = views.get(id)
        if (current === undefined) return
        const next = change(current)
        if (next !== current) useViews.setState(new Map(views).set(id, next), true)
      },
      [id],
    )
    const push = (next: View, triggerId?: string) => {
      if (!id || getId() !== id) return
      const nextId = crypto.randomUUID()
      const parent = parents.get(id)
      parents.set(nextId, { root: parent?.root ?? id, depth: (parent?.depth ?? 0) + 1 })
      lastByTrigger.set(triggerId, nextId)
      useViews.setState(new Map(useViews.getState()).set(nextId, next), true)
      const { href, state } = history.location
      const entry: DialogHistoryState = { ...state, dialog: { kind, id: nextId } }
      history.push(href, entry)
    }
    const parent = id ? parents.get(id) : undefined
    const back = () => {
      if (id && getId() === id) history.back()
    }
    return { id, view, close, update, push, back, nested: !!parent, root: parent?.root ?? id }
  }

  return { useOpen, useView }
}
