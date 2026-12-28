import type { ComponentProps, ReactNode } from 'react'
import { ClearButton } from '@/components/ui/clear-button'
import { cn } from '@/lib/utils'

function Input({ className, type, ...props }: ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'h-10 w-full min-w-0 rounded-md border border-transparent bg-secondary px-3 text-sm outline-none select-text placeholder:text-subtle-foreground focus-visible:border-input focus-visible:bg-accent disabled:opacity-50 aria-invalid:border-destructive',
        className,
      )}
      {...props}
    />
  )
}

function InputFrame({
  art,
  onClear,
  children,
  className,
  ...props
}: ComponentProps<'div'> & { art?: ReactNode; onClear?: (() => void) | undefined }) {
  return (
    <div className={cn('relative flex items-center', className)} {...props}>
      {art !== undefined && <div className="pointer-events-none absolute left-1.5 size-6 *:size-full">{art}</div>}
      {children}
      {onClear !== undefined && <ClearButton onClear={onClear} />}
    </div>
  )
}

export { Input, InputFrame }
