import type { ComponentProps } from 'react'
import { Hint } from '@/components/hint'
import { Button } from '@/components/ui/button'

type HintIconButtonProps = Pick<ComponentProps<typeof Hint>, 'label' | 'keys' | 'side' | 'contentClassName'> &
  ComponentProps<typeof Button>

export function HintIconButton({
  label,
  keys,
  side,
  contentClassName,
  variant = 'ghost',
  size = 'icon',
  ...props
}: HintIconButtonProps) {
  return (
    <Hint label={label ?? props['aria-label']} side={side} contentClassName={contentClassName} {...(keys && { keys })}>
      <Button variant={variant} size={size} {...props} />
    </Hint>
  )
}
