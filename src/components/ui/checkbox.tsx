import { CheckIcon } from 'lucide-react'
import { Checkbox as CheckboxPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

function Checkbox({ className, ...props }: ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        'peer grid size-4 shrink-0 place-items-center rounded-sm border border-muted-foreground transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring/50 disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator>
        <CheckIcon className="size-3.5" strokeWidth={3} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

function SelectionCheckbox({ className, ...props }: ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="selection-checkbox"
      className={cn(
        'group/selection-checkbox grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm border border-white/15 outline-none focus-visible:ring-1 focus-visible:ring-ring/50 disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className="size-[11px] rounded-xs bg-black transition-colors group-data-[state=checked]/selection-checkbox:bg-primary"
      />
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox, SelectionCheckbox }
