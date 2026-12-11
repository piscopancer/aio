import type { ReactNode } from 'react'
import tumbleweed from '@/assets/tumbleweed.svg'
import { cn } from '@/lib/utils'

export function TumbleweedMessage({
  children,
  wide = false,
  captionInFlow = false,
}: {
  children: ReactNode
  wide?: boolean
  captionInFlow?: boolean
}) {
  return (
    <figure className="relative">
      <img
        src={tumbleweed}
        alt=""
        className={cn('mx-auto h-auto max-w-full opacity-50 invert', wide ? 'w-48' : 'w-28')}
      />
      <figcaption
        className={cn('mt-2 text-center text-sm text-foreground/70', !captionInFlow && 'absolute inset-x-0 top-full')}
      >
        {children}
      </figcaption>
    </figure>
  )
}
