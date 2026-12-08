import { useQuery } from '@tanstack/react-query'
import { useCanGoBack, useRouter } from '@tanstack/react-router'
import { ChevronLeftIcon, ChevronRightIcon, type LucideIcon, SettingsIcon } from 'lucide-react'
import type { ComponentProps } from 'react'
import apricotIcon from '@/assets/apricot-color.svg'
import type { FoundSong } from '@/bindings'
import { DownloadsButton } from '@/components/downloads-button'
import { Hint } from '@/components/hint'
import { Search } from '@/components/search'
import { SettingsDialog } from '@/components/settings-dialog'
import { Button } from '@/components/ui/button'
import { BACK_KEYS, FORWARD_KEYS } from '@/lib/layout'
import { queries } from '@/lib/query'

/** App bar that also serves as the window's title bar: the brand and history arrows, the search, then the settings; empty stretches drag the window. */
export function Toolbar({
  onDownloadMore,
  onDownloadSearch,
  onSongLink,
}: {
  onDownloadMore: () => void
  onDownloadSearch: (query: string, song?: FoundSong) => void
  onSongLink: (link: string) => void
}) {
  const { history } = useRouter()
  const canGoBack = useCanGoBack()
  return (
    <header
      data-tauri-drag-region
      onMouseDownCapture={(event) => {
        // Tauri cancels the press on a drag stretch to move the window, which would keep the search focused
        const { target } = event
        const focused = document.activeElement
        if (
          target instanceof HTMLElement &&
          target.hasAttribute('data-tauri-drag-region') &&
          focused instanceof HTMLElement
        )
          focused.blur()
      }}
      className="grid h-toolbar shrink-0 grid-cols-[minmax(20rem,1fr)_minmax(0,var(--container-md))_minmax(20rem,1fr)]"
    >
      <div data-tauri-drag-region className="flex items-center gap-6 pl-5">
        <Brand />
        <div className="flex gap-2">
          <ToolButton
            icon={ChevronLeftIcon}
            label="Back"
            keys={BACK_KEYS}
            disabled={!canGoBack}
            onClick={() => history.back()}
          />
          <ToolButton icon={ChevronRightIcon} label="Forward" keys={FORWARD_KEYS} onClick={() => history.forward()} />
        </div>
      </div>
      <div data-tauri-drag-region className="flex min-w-0 justify-center">
        <Search onDownloadSearch={onDownloadSearch} onSongLink={onSongLink} />
      </div>
      <div data-tauri-drag-region className="title-bar flex items-center justify-end gap-2">
        <DownloadsButton onDownloadMore={onDownloadMore} />
        <SettingsDialog>
          <ToolButton icon={SettingsIcon} label="Settings" />
        </SettingsDialog>
      </div>
    </header>
  )
}

/** App icon and the dev scenario badge. */
function Brand() {
  const { data: scenario } = useQuery(queries.scenario())
  return (
    <div className="flex items-center gap-2">
      <img src={apricotIcon} alt="" className="pointer-events-none size-7" />
      {scenario != null && (
        <Hint label={`Started with --scenario ${scenario}, changes are not saved`}>
          <span className="rounded-full border border-primary/60 px-2 py-0.5 text-xs text-primary">{scenario}</span>
        </Hint>
      )}
    </div>
  )
}

/** Round icon button of the toolbar with its label as a hint; extra props reach the button, so it can serve as a trigger. */
function ToolButton({
  icon: Icon,
  label,
  keys,
  ...props
}: Omit<ComponentProps<typeof Button>, 'children'> & {
  icon: LucideIcon
  label: string
  keys?: ComponentProps<typeof Hint>['keys']
}) {
  return (
    <Hint label={label} {...(keys && { keys })}>
      <Button
        variant="ghost"
        size="icon"
        aria-label={label}
        className="size-9 bg-surface hover:bg-surface-hover"
        {...props}
      >
        <Icon className="size-5" />
      </Button>
    </Hint>
  )
}
