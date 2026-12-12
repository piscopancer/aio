import { open } from '@tauri-apps/plugin-dialog'
import { FolderIcon } from 'lucide-react'
import type { ComponentProps } from 'react'
import { Button } from '@/components/ui/button'

export function DownloadFolderPicker({
  path,
  title,
  onChange,
  onReset,
  type,
}: {
  path: string | undefined
  title: string
  onChange: (path: string) => void
  onReset?: (() => void) | undefined
} & Pick<ComponentProps<typeof Button>, 'type'>) {
  return (
    <div className="flex items-center gap-3 rounded-md bg-secondary px-3 py-2 text-sm">
      <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate select-text">{path ?? '…'}</span>
      {onReset !== undefined && (
        <Button type={type} variant="ghost" size="sm" onClick={onReset}>
          Default
        </Button>
      )}
      <Button
        type={type}
        variant="ghost"
        size="sm"
        onClick={async () => {
          const picked = await open({ directory: true, title, ...(path !== undefined && { defaultPath: path }) })
          if (picked !== null) onChange(picked)
        }}
      >
        Change
      </Button>
    </div>
  )
}
