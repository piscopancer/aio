import { openUrl } from '@tauri-apps/plugin-opener'
import { DownloadIcon, ExternalLinkIcon, MonitorIcon, PlayIcon, SlidersHorizontalIcon, TagIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import discordMark from '@/assets/discord.svg'
import githubMark from '@/assets/github.svg'
import { DiscordSettings } from '@/components/discord-settings'
import { DownloadSettings } from '@/components/download-settings'
import { PlaybackSettings } from '@/components/playback-settings'
import { SettingsGroup } from '@/components/settings-field'
import { TraySettings } from '@/components/tray-settings'
import { UpdateSection } from '@/components/update-section'
import { Dialog, DialogContent, DialogHeader, DialogTrigger } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { PillTabsTrigger, tabPillListClass } from '@/components/ui/tab-pills'
import { Tabs, TabsContent, TabsList } from '@/components/ui/tabs'
import { createDialogHistory } from '@/lib/dialog-history'
import { reportError } from '@/lib/errors'
import { cn } from '@/lib/utils'

const repository = 'https://github.com/piscopancer/aio'
const githubLinks = [
  { href: repository, prefix: '', label: 'Project on GitHub' },
  { href: `${repository}/issues/new`, prefix: 'Found a bug?', label: 'Submit an issue' },
]

function GeneralSettings() {
  return (
    <div className="grid gap-4">
      <SettingsGroup title="Playback" icon={<PlayIcon aria-hidden="true" />}>
        <PlaybackSettings />
      </SettingsGroup>
      <SettingsGroup title="System" icon={<MonitorIcon aria-hidden="true" />}>
        <TraySettings />
      </SettingsGroup>
      <SettingsGroup title="Discord" icon={<img src={discordMark} alt="" className="size-4 shrink-0" />}>
        <DiscordSettings />
      </SettingsGroup>
      <SettingsGroup title="Version" icon={<TagIcon aria-hidden="true" />}>
        <UpdateSection />
        {githubLinks.map(({ href, prefix, label }) => (
          <div key={href} className="flex items-center gap-3 text-sm">
            <img src={githubMark} alt="" className="size-4 shrink-0 invert" />
            <div className="flex flex-wrap items-center gap-x-1">
              {prefix}
              <a
                href={href}
                className="inline-flex items-center gap-1 text-primary hover:underline"
                onClick={(event) => {
                  event.preventDefault()
                  void openUrl(href).catch(reportError)
                }}
              >
                {label}
                <ExternalLinkIcon aria-hidden="true" className="size-3.5 shrink-0" />
              </a>
            </div>
          </div>
        ))}
      </SettingsGroup>
    </div>
  )
}

/** Sections of the settings dialog, in the order the tab list shows them. */
const sections = [
  { value: 'general', label: 'General', icon: SlidersHorizontalIcon, content: GeneralSettings },
  { value: 'downloads', label: 'Downloads', icon: DownloadIcon, content: DownloadSettings },
] as const

type SettingsTab = (typeof sections)[number]['value']
const settingsHistory = createDialogHistory<{ tab: SettingsTab }>('settings')

function SettingsTabs({ active, onChange }: { active: SettingsTab; onChange: (tab: SettingsTab) => void }) {
  return (
    <Tabs
      value={active}
      onValueChange={(value) => {
        const tab = sections.find((section) => section.value === value)
        if (tab !== undefined) onChange(tab.value)
      }}
      className="min-h-0 flex-1"
    >
      <TabsList aria-label="Settings sections" className={cn(tabPillListClass, 'mx-6 mt-6 self-start')}>
        {sections.map(({ value, label, icon: Icon }) => (
          <PillTabsTrigger key={value} value={value} activeLayoutId={active === value ? 'settings-tab-chip' : undefined}>
            <Icon />
            {label}
          </PillTabsTrigger>
        ))}
      </TabsList>
      {sections.map(({ value, content: Content }) => (
        <TabsContent key={value} value={value} className="min-h-0">
          <ScrollArea className="h-full" viewportClassName="px-6 pb-6">
            <Content />
          </ScrollArea>
        </TabsContent>
      ))}
    </Tabs>
  )
}

/** App settings, opened by the given trigger. */
export function SettingsDialog({ children }: { children: ReactNode }) {
  const open = settingsHistory.useOpen()
  const { view, close, update } = settingsHistory.useView()
  return (
    <Dialog
      open={view !== undefined}
      onOpenChange={(isOpen) => {
        if (isOpen) open(() => ({ tab: sections[0].value }))
        else close()
      }}
    >
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent expandable aria-describedby={undefined} className="h-[calc(100dvh-4rem)] max-w-2xl bg-background">
        <DialogHeader heading="Settings" />
        {view !== undefined && <SettingsTabs active={view.tab} onChange={(tab) => update(() => ({ tab }))} />}
      </DialogContent>
    </Dialog>
  )
}
