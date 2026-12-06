import type { Tool, ToolInstall } from '@/bindings'
import { formatBytes } from '@/lib/format'

/** Names of the download tools as the app shows them. */
export const toolNames = {
  ytDlp: 'yt-dlp',
  ffmpeg: 'FFmpeg',
  deno: 'Deno',
  qwen: 'Qwen',
  qwenAligner: 'Qwen ForcedAligner',
} as const satisfies Record<Tool, string>

export type TransferBytes = Pick<ToolInstall, 'doneBytes' | 'totalBytes'>

export function transferPercent(bytes: TransferBytes | undefined) {
  return bytes?.doneBytes != null && bytes.totalBytes
    ? Math.min((bytes.doneBytes / bytes.totalBytes) * 100, 100)
    : undefined
}

/** How much of a tool has arrived, with the total when the server says it. */
export function installAmount(install: ToolInstall) {
  const done = formatBytes(install.doneBytes ?? 0)
  return install.totalBytes == null ? done : `${done} of ${formatBytes(install.totalBytes)}`
}

/** Bar for a download. It pulses until the total size is known. */
export function InstallBar({ install }: { install: TransferBytes | undefined }) {
  const percent = transferPercent(install)
  return (
    <div
      role="progressbar"
      aria-label="Download progress"
      aria-valuenow={percent === undefined ? undefined : Math.floor(percent)}
      className="h-1 overflow-hidden rounded-full bg-foreground/20"
    >
      {percent === undefined ? (
        <div className="h-full w-full bg-primary/50 motion-safe:animate-pulse" />
      ) : (
        <div className="h-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
      )}
    </div>
  )
}
