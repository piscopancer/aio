import { EyeIcon } from 'lucide-react'
import { SwitchField } from '@/components/settings-field'
import { player, usePlayer } from '@/lib/player'

/** Whether Discord shows the playing song on the user's profile. */
export function DiscordSettings() {
  const shown = usePlayer((state) => state.discordStatus)
  return (
    <SwitchField
      title="Display Status"
      icon={EyeIcon}
      hint="Shares what you’re listening to on Discord"
      checked={shown}
      onCheckedChange={player.setDiscordStatus}
    />
  )
}
