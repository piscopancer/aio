import { useMutation, useQuery } from '@tanstack/react-query'
import { PanelBottomIcon, PowerIcon } from 'lucide-react'
import { SwitchField } from '@/components/settings-field'
import { mutations, queries } from '@/lib/query'

/** Whether the app starts with Windows, whether that start stays in the tray, and whether closing the window hides it there. */
export function TraySettings() {
  const { data: autostart = false } = useQuery(queries.autostart())
  const { data: settings } = useQuery(queries.windowSettings())
  const setAutostart = useMutation(mutations.setAutostart())
  const setStartHidden = useMutation(mutations.setStartHidden())
  const setCloseToTray = useMutation(mutations.setCloseToTray())
  return (
    <>
      <SwitchField
        title="Start with Windows"
        icon={PowerIcon}
        hint="Opens Aio when you sign in"
        checked={autostart}
        disabled={setAutostart.isPending}
        onCheckedChange={setAutostart.mutate}
      />
      <SwitchField
        title="Start in the tray"
        icon={PanelBottomIcon}
        hint="Keeps the window hidden at startup"
        checked={settings?.startHidden ?? false}
        disabled={!autostart || settings === undefined}
        onCheckedChange={setStartHidden.mutate}
      />
      <SwitchField
        title="Close to the tray"
        icon={PanelBottomIcon}
        hint="Keeps Aio running in the tray when the window closes"
        checked={settings?.closeToTray ?? false}
        disabled={settings === undefined}
        onCheckedChange={setCloseToTray.mutate}
      />
    </>
  )
}
