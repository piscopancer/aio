import { toast } from 'sonner'
import { create } from 'zustand'
import { type DownloadView, type ScanProgress, type Tool, type ToolsView, events } from '@/bindings'
import { reportError } from '@/lib/errors'
import { CommandError } from '@/lib/ipc'
import { syncPlayer } from '@/lib/player'
import { invalidateLibrary, queries, queryClient } from '@/lib/query'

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
      for (const tool of after) {
        if (!before.has(tool)) dismissToolDownload(tool)
      }

      const completed = [...before].filter((tool) => !after.has(tool) && payload.versions[tool] !== null)
      const extractorUpdated =
        previous?.updating === true &&
        !payload.updating &&
        payload.versions.ytDlp !== null &&
        previous.versions.ytDlp !== payload.versions.ytDlp
      if (extractorUpdated && !completed.includes('ytDlp')) completed.push('ytDlp')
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
    if (download.stage.kind === 'done') toast.success(`Downloaded ${download.title}`)
    else if (download.stage.kind === 'failed')
      reportError(new CommandError(download.stage.error), `${download.title} failed`)
  }
}
