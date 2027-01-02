import { create } from 'zustand'
import { type DownloadView, type ScanProgress, type Tool, type ToolsView, events } from '@/bindings'
import { reportError } from '@/lib/errors'
import { CommandError } from '@/lib/ipc'
import { syncPlayer } from '@/lib/player'
import { invalidateLibrary, queries, queryClient } from '@/lib/query'
import { toasts } from '@/lib/toasts'

/** Progress of the running library scan, `null` while no scan runs. */
export const useScan = create<ScanProgress | null>()(() => null)

/** Completed tool downloads in this run of the app, newest first. */
export const useCompletedToolDownloads = create<Tool[]>()(() => [])

export function dismissToolDownload(tool: Tool) {
  useCompletedToolDownloads.setState((completed) => completed.filter((entry) => entry !== tool), true)
}

function activeTools(view: ToolsView | undefined) {
  const tools = new Set(view?.transcriptionInstalls.map(({ tool }) => tool))
  if (view?.installing) tools.add(view.installing.tool)
  return tools
}

/** Connects the frontend to every backend event once, at startup. */
export async function connectBackend() {
  await Promise.all([
    syncPlayer(),
    events.libraryChanged.listen(() => void invalidateLibrary()),
    events.historyChanged.listen(() => void queryClient.invalidateQueries(queries.home())),
    events.playbackFailed.listen(({ payload }) => reportError(new CommandError(payload))),
    events.scanProgress.listen(({ payload }) => useScan.setState(payload.done < payload.total ? payload : null, true)),
    events.downloadsChanged.listen(({ payload }) => {
      const { queryKey } = queries.downloads()
      announceFinished(queryClient.getQueryData(queryKey) ?? [], payload)
      queryClient.setQueryData(queryKey, payload)
    }),
    events.toolsChanged.listen(({ payload }) => {
      const { queryKey } = queries.downloadTools()
      const previous = queryClient.getQueryData(queryKey)
      const before = activeTools(previous)
      const after = activeTools(payload)
      const updating = new Set(payload.updates.map(({ tool }) => tool))
      for (const tool of after) {
        if (!before.has(tool)) dismissToolDownload(tool)
      }
      for (const { tool, install } of payload.updates) {
        if (install !== null && !previous?.updates.some((update) => update.tool === tool && update.install !== null)) {
          dismissToolDownload(tool)
        }
      }

      const completed = [...before].filter((tool) => !after.has(tool) && payload.versions[tool] !== null)
      for (const { tool, previousVersion } of previous?.updates ?? []) {
        const version = payload.versions[tool]
        if (!updating.has(tool) && version !== null && version !== previousVersion && !completed.includes(tool)) {
          completed.push(tool)
        }
      }
      if (completed.length > 0) {
        useCompletedToolDownloads.setState(
          (entries) => [...completed, ...entries.filter((tool) => !completed.includes(tool))],
          true,
        )
      }
      queryClient.setQueryData(queryKey, payload)
    }),
  ])
}

/** Toasts each download that has just finished or failed. */
function announceFinished(before: DownloadView[], after: DownloadView[]) {
  for (const download of after) {
    const previous = before.find((d) => d.id === download.id)?.stage.kind
    if (previous === download.stage.kind) continue
    if (download.stage.kind === 'done') {
      for (const id of download.playlistIds) void queryClient.invalidateQueries(queries.playlist(id))
      toasts.downloaded({ id: download.stage.trackId, title: download.title })
    } else if (download.stage.kind === 'failed')
      toasts.downloadFailed(download, new CommandError(download.stage.error))
  }
}
