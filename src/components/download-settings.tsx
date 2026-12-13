import { useIsMutating, useMutation, useQuery } from '@tanstack/react-query'
import { formatDistanceToNow, fromUnixTime } from 'date-fns'
import { CircleFadingArrowUpIcon, FolderIcon, HardDriveIcon, WrenchIcon } from 'lucide-react'
import type { ToolVersions, ToolsView } from '@/bindings'
import { DownloadFolderPicker } from '@/components/download-folder-picker'
import { DownloadButton, DownloadProgressButton } from '@/components/download-progress-button'
import { Hint } from '@/components/hint'
import { Field, SettingsGroup } from '@/components/settings-field'
import { installAmount, toolNames, transferPercent, wholeTransferPercent } from '@/components/tool-install'
import { ProgressBar } from '@/components/ui/progress-bar'
import { mutations, queries } from '@/lib/query'

/** Cards of the tools managed by Aio. */
const tools = [
  { key: 'ytDlp', role: 'reads YouTube and YouTube Music' },
  { key: 'ffmpeg', role: 'converts and repairs audio' },
  { key: 'deno', role: 'runs the scripts YouTube requires' },
  { key: 'qwen', role: 'transcribes lyrics' },
  { key: 'qwenAligner', role: 'syncs lyrics' },
] as const satisfies readonly { key: keyof ToolVersions; role: string }[]

/** Downloads tab of the settings: the default folder and the tools downloads run on. */
export function DownloadSettings() {
  const { data: settings } = useQuery(queries.downloadSettings())
  const { data: toolsView } = useQuery(queries.downloadTools())
  const transcriptionEnabled = toolsView?.transcriptionEnabled === true
  const setFolder = useMutation(mutations.setDownloadFolder())
  const update = useMutation(mutations.updateDownloadTools())
  const installing = toolsView?.installing ?? toolsView?.transcriptionInstalls[0] ?? null
  const checkingForUpdates = toolsView?.updating === true
  const busy = update.isPending || checkingForUpdates || installing !== null
  const showButtonProgress = busy && !checkingForUpdates
  const versions = toolsView?.versions
  const complete = versions?.ytDlp != null && versions.ffmpeg != null && versions.deno != null
  const checkedAt = toolsView?.checkedAt == null ? null : fromUnixTime(toolsView.checkedAt)
  const installMissingToolsLabel = 'Install missing tools'
  const updateToolsButton = (
    <DownloadButton
      variant="secondary"
      className="w-auto bg-foreground/10 px-4 hover:bg-foreground/15"
      disabled={busy}
      onClick={() => update.mutate()}
    >
      <CircleFadingArrowUpIcon className={showButtonProgress ? 'animate-spin' : undefined} />
      <span className="grid">
        <span aria-hidden="true" className="invisible col-start-1 row-start-1">
          {installMissingToolsLabel}
        </span>
        <span className="col-start-1 row-start-1">
          {showButtonProgress
            ? installing !== null
              ? 'Installing'
              : 'Updating'
            : complete
              ? 'Update tools'
              : installMissingToolsLabel}
        </span>
      </span>
    </DownloadButton>
  )

  return (
    <div className="grid gap-4">
      <SettingsGroup title="Storage" icon={<HardDriveIcon aria-hidden="true" />}>
        <Field
          title="Download folder"
          icon={FolderIcon}
          hint="Default location for saved downloads"
        >
          <DownloadFolderPicker
            path={settings?.folder}
            title="Save downloads to"
            hideFolderIcon
            onChange={(path) => setFolder.mutate(path)}
            onReset={() => setFolder.mutate(null)}
          />
        </Field>
      </SettingsGroup>
      <SettingsGroup
        title="Tools"
        icon={<WrenchIcon aria-hidden="true" />}
        description={
          transcriptionEnabled ? 'Utilities for downloads and lyric transcription' : 'Utilities for downloads'
        }
        actions={
          checkedAt === null ? (
            updateToolsButton
          ) : (
            <Hint label={`Last checked ${formatDistanceToNow(checkedAt, { addSuffix: true })}`} side="top">
              <span className="inline-flex">{updateToolsButton}</span>
            </Hint>
          )
        }
      >
        <ul className="grid gap-2">
          {tools
            .filter(({ key }) => transcriptionEnabled || (key !== 'qwen' && key !== 'qwenAligner'))
            .map((tool) => (
              <ToolCard key={tool.key} tool={tool} view={toolsView} />
            ))}
        </ul>
      </SettingsGroup>
    </div>
  )
}

/** One tool with its role and version, or the progress of fetching or updating it. */
function ToolCard({ tool, view }: { tool: (typeof tools)[number]; view: ToolsView | undefined }) {
  const { key } = tool
  const update = view?.updates.find(({ tool }) => tool === key)
  const install =
    view?.installing?.tool === key
      ? view.installing
      : (update?.install ?? view?.transcriptionInstalls.find((install) => install.tool === key) ?? null)
  const isQwen = key === 'qwen' || key === 'qwenAligner'
  const updating = update !== undefined
  const percent = wholeTransferPercent(install?.phase === 'downloading' ? install : undefined)
  const version = view?.versions[tool.key] ?? null
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-4 rounded-lg bg-card p-2 text-sm">
      <div className="grid size-10 shrink-0 place-items-center rounded-sm bg-foreground/10">
        <WrenchIcon aria-hidden="true" className="size-5 text-muted-foreground" />
      </div>
      <div className="grid gap-3">
        <div className="flex items-center gap-4">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="font-semibold">{toolNames[key]}</span>
            <span className="text-xs text-muted-foreground">{tool.role}</span>
          </div>
          {isQwen ? (
            <QwenDownloadControl tool={key} view={view} />
          ) : install !== null || updating ? (
            <DownloadProgressButton
              title={toolNames[key]}
              label={install === null ? 'Checking for updates' : installAmount(install)}
              percent={percent}
            />
          ) : (
            <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
              <span className="truncate select-text">{version ?? 'Not installed'}</span>
            </span>
          )}
        </div>
        {install !== null && !isQwen && <ProgressBar percent={transferPercent(install)} label="Download progress" />}
      </div>
    </li>
  )
}

function QwenDownloadControl({ tool, view }: { tool: 'qwen' | 'qwenAligner'; view: ToolsView | undefined }) {
  const downloadOptions = mutations.downloadQwen()
  const cancelOptions = mutations.cancelTranscriptionDownload()
  const download = useMutation(downloadOptions)
  const cancel = useMutation(cancelOptions)
  const starting =
    useIsMutating({
      mutationKey: downloadOptions.mutationKey,
      predicate: (mutation) => mutation.state.variables === tool,
    }) > 0
  const cancelling = view?.cancellingTranscriptionTools.includes(tool) === true || cancel.isPending
  const install = view?.transcriptionInstalls.find((install) => install.tool === tool)
  const percent = wholeTransferPercent(install?.phase === 'downloading' ? install : undefined)
  const version = view?.versions[tool]
  const name = toolNames[tool]
  if (install !== undefined || starting) {
    const label =
      install === undefined
        ? 'Waiting for the tool installer…'
        : install.phase === 'installing'
          ? `Installing ${toolNames[install.tool]}`
          : installAmount(install)
    return (
      <DownloadProgressButton
        title={name}
        label={cancelling ? `Cancelling ${name} download…` : label}
        percent={percent}
        onCancel={() => cancel.mutate(tool)}
        canceling={cancelling}
      />
    )
  }
  if (view === undefined || version != null) {
    return <span className="truncate text-xs text-muted-foreground tabular-nums select-text">{version ?? '…'}</span>
  }
  return (
    <Hint label={`Download ${name}`}>
      <DownloadButton
        aria-label={`Download ${name}`}
        onClick={() => download.mutate(tool)}
      />
    </Hint>
  )
}
