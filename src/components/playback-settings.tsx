import { ChartBellCurveIcon, LanguagesIcon, OpacityIcon } from 'lucide-react'
import { useLayout } from '@/lib/layout'
import { useId } from 'react'
import { PlayerSlider, useSliderDraft } from '@/components/player-slider'
import { Field, SwitchField } from '@/components/settings-field'
import { CROSSFADE_MAX, player, usePlayer } from '@/lib/player'

/** How songs fade as they start, stop, pause and resume, and how far one song plays over the next. */
export function PlaybackSettings() {
  const showTranslation = useLayout((state) => state.showTranslation)
  const fades = usePlayer((state) => state.fades)
  const crossfade = usePlayer((state) => state.crossfade)
  const [shown, setDraft, sliding] = useSliderDraft(crossfade)
  const crossfadeHintId = useId()
  return (
    <>
      <SwitchField
        title="Fade songs in and out"
        icon={ChartBellCurveIcon}
        hint="Softens playback starts and stops"
        checked={fades}
        onCheckedChange={player.setFades}
      />
      <Field
        title="Crossfade"
        icon={OpacityIcon}
        hint="Blends the transition between songs"
        hintId={crossfadeHintId}
        actions={
          <div className="flex w-48 max-w-full items-center gap-4">
            <PlayerSlider
              aria-label="Crossfade"
              aria-describedby={crossfadeHintId}
              className="w-full"
              max={CROSSFADE_MAX}
              step={1}
              value={shown}
              thumbHint={sliding ? String(shown) : null}
              onDraftChange={setDraft}
              onApply={player.setCrossfade}
              applyWhileDragging
              animateWhileDragging
            />
            <span className="w-10 text-sm text-muted-foreground tabular-nums">
              {shown === 0 ? 'Off' : `${shown} s`}
            </span>
          </div>
        }
      />
      <SwitchField
        title="Show translation below lyrics"
        icon={LanguagesIcon}
        hint="Match non-empty lines in order"
        checked={showTranslation}
        onCheckedChange={(showTranslation) => useLayout.setState({ showTranslation })}
      />
    </>
  )
}
