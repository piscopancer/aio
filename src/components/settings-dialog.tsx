import { DownloadIcon, SlidersHorizontalIcon } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { DiscordSettings } from '@/components/discord-settings'
import { DownloadSettings } from '@/components/download-settings'
import { PlaybackSettings } from '@/components/playback-settings'
import { TraySettings } from '@/components/tray-settings'
import { UpdateSection } from '@/components/update-section'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { ActiveTabPill, tabPillClass, tabPillListClass } from '@/components/ui/tab-pills'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'

/** General tab: how songs fade, whether Discord shows them, how the app starts and closes, then, set apart below, the app version and its updates. */
function GeneralSettings() {
  return (
    <div className="grid gap-6">
      <PlaybackSettings />
      <DiscordSettings />
      <TraySettings />
      <hr />
      <UpdateSection />
    </div>
  )
}

/** Sections of the settings dialog, in the order the tab list shows them. */
const sections = [
  { value: 'general', label: 'General', icon: SlidersHorizontalIcon, content: GeneralSettings },
  { value: 'downloads', label: 'Downloads', icon: DownloadIcon, content: DownloadSettings },
] as const

function SettingsTabs() {
  const [active, setActive] = useState<string>(sections[0].value)
  return (
    <Tabs value={active} onValueChange={setActive} className="min-h-0 flex-1 p-6">
      <TabsList aria-label="Settings sections" className={cn(tabPillListClass, 'self-start')}>
        {sections.map(({ value, label, icon: Icon }) => (
          <TabsTrigger key={value} value={value} className={cn(tabPillClass, 'py-0 data-[state=active]:bg-transparent')}>
            {active === value && <ActiveTabPill layoutId="settings-tab-chip" />}
            <Icon />
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      {sections.map(({ value, content: Content }) => (
        <TabsContent key={value} value={value} className="min-h-0 overflow-y-auto">
          <Content />
        </TabsContent>
      ))}
    </Tabs>
  )
}

/** App settings, opened by the given trigger. */
export function SettingsDialog({ children }: { children: ReactNode }) {
  return (
    <Dialog>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent aria-describedby={undefined} className="h-[calc(100dvh-4rem)] max-w-2xl bg-background">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
        </DialogHeader>
        <SettingsTabs />
      </DialogContent>
    </Dialog>
  )
}
