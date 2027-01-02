import type { CSSProperties } from 'react'
import { Toaster as Sonner, type ToasterProps } from 'sonner'
import { toastIcons } from '@/lib/toasts'

/** Theme variables of sonner mapped onto the app tokens, and the app's font, which sonner's own stylesheet replaces with the system one. */
const style = {
  fontFamily: 'inherit',
  '--normal-bg': 'var(--popover)',
  '--normal-text': 'var(--popover-foreground)',
  '--normal-border': 'var(--border)',
} as CSSProperties // custom properties are missing from CSSProperties

function Toaster(props: Omit<ToasterProps, 'icons'>) {
  return (
    <Sonner
      theme="dark"
      position="bottom-center"
      offset={104}
      style={style}
      icons={toastIcons}
      swipeDirections={['left', 'right', 'bottom']}
      {...props}
    />
  )
}

export { Toaster }
