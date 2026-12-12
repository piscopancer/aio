import { useQuery } from '@tanstack/react-query'
import { wholeTransferPercent } from '@/components/tool-install'
import { Button } from '@/components/ui/button'
import { ExplainOnHover } from '@/components/ui/field-label'
import { formatBytes } from '@/lib/format'
import { queries } from '@/lib/query'
import { type UpdateStatus, checkForUpdates, installUpdate, useUpdates } from '@/lib/updates'

/** One line on where the app stands with updates. */
function describe(status: UpdateStatus) {
  switch (status.kind) {
    case 'idle':
      return 'Not checked yet.'
    case 'checking':
      return 'Checking for updates…'
    case 'latest':
      return 'You are on the latest version.'
    case 'downloading': {
      const percent = wholeTransferPercent(status)
      const progress = percent === undefined ? formatBytes(status.doneBytes) : `${percent}%`
      return `Downloading version ${status.version}, ${progress}.`
    }
    case 'ready':
      return `Version ${status.version} is ready to install.`
    case 'failed':
      return `Update failed: ${status.message}`
    case 'unsupported':
      return 'Updates are only available in the installed app.'
    default:
      return status satisfies never
  }
}

export function InstallUpdateButton() {
  return (
    <Button type="button" size="sm" onClick={() => void installUpdate()}>
      Restart and update
    </Button>
  )
}

/** The installed version, its update status and the button that moves it along. */
export function UpdateSection() {
  const status = useUpdates()
  const { data: version } = useQuery(queries.appVersion())
  const busy = status.kind === 'checking' || status.kind === 'downloading'
  return (
    <div className="flex items-center justify-between gap-4">
      <ExplainOnHover hint={describe(status)}>
        <span className="cursor-help">
          Version
          {version !== undefined && <span className="ml-2 text-muted-foreground">{version}</span>}
        </span>
      </ExplainOnHover>
      {status.kind === 'ready' ? (
        <InstallUpdateButton />
      ) : (
        <Button
          size="sm"
          variant="secondary"
          disabled={busy || status.kind === 'unsupported'}
          onClick={() => void checkForUpdates()}
        >
          Check now
        </Button>
      )}
    </div>
  )
}
