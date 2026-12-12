import { LocateFixedIcon } from 'lucide-react'
import type { ComponentProps } from 'react'
import { HintIconButton } from '@/components/hint-icon-button'

export function JumpToTrackButton(
  props: Pick<ComponentProps<typeof HintIconButton>, 'type' | 'aria-label' | 'keys' | 'contentClassName' | 'onClick'>,
) {
  return (
    <HintIconButton label="Jump to" className="text-subtle-foreground hover:bg-foreground/10" {...props}>
      <LocateFixedIcon />
    </HintIconButton>
  )
}
