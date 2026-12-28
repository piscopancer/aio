import { XIcon } from 'lucide-react'
import type { ComponentProps } from 'react'
import { Marquee } from '@/components/marquee'
import { cn } from '@/lib/utils'

/** The text of a capsule, such as an artist or a genre: one short width for every capsule, running as a marquee when the text is longer. */
export function ChipLabel({ children }: { children: string }) {
  return (
    <Marquee play="always" className="max-w-36">
      {children}
    </Marquee>
  )
}

export function ChipRemoveButton({ className, ...props }: Pick<
  ComponentProps<'button'>, 'aria-label' | 'className' | 'onClick' | 'onPointerDownCapture'
>) {
  return (
    <button
      type="button"
      className={cn(
        'flex size-6 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground',
        className,
      )}
      {...props}
    >
      <XIcon className="size-3.5" />
    </button>
  )
}
