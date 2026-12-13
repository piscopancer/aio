import { open } from '@tauri-apps/plugin-dialog'
import { FolderIcon } from 'lucide-react'
import type { ComponentProps } from 'react'
import { Marquee } from '@/components/marquee'
import { Button } from '@/components/ui/button'

export function DownloadFolderPicker({
  path,
  title,
  onChange,
  onReset,
  hideFolderIcon = false,
  type,
}: {
  path: string | undefined
  title: string
  onChange: (path: string) => void
  onReset?: (() => void) | undefined
  hideFolderIcon?: boolean
} & Pick<ComponentProps<typeof Button>, 'type'>) {
  return (
    <div className="group flex min-w-0 items-center gap-3 rounded-full bg-secondary py-1 pr-1 pl-3 text-sm">
      {!hideFolderIcon && <FolderIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
      <Marquee className="min-w-0 flex-1 select-text">{path ?? '…'}</Marquee>
      <div className="flex shrink-0 gap-1">
        {onReset !== undefined && (
          <Button type={type} variant="secondary" size="sm" onClick={onReset}>
            Default
          </Button>
        )}
        <Button
          type={type}
          variant="secondary"
          size="sm"
          onClick={async () => {
            const picked = await open({ directory: true, title, ...(path !== undefined && { defaultPath: path }) })
            if (picked !== null) onChange(picked)
          }}
        >
          Change
        </Button>
      </div>
    </div>
  )
}
