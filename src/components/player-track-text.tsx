import type { ReactNode } from 'react'
import { Marquee } from '@/components/marquee'
import { cn } from '@/lib/utils'

export function PlayerTrackText({
  title,
  artists,
  className,
}: { title: ReactNode; artists: ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-w-0 flex-col', className)}>
      <Marquee play="always" className="text-sm font-medium">
        {title}
      </Marquee>
      {typeof artists === 'string' ? (
        <Marquee play="always" className="text-xs text-muted-foreground">
          {artists}
        </Marquee>
      ) : (
        artists
      )}
    </div>
  )
}
