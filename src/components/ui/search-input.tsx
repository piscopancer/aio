import { SearchIcon } from 'lucide-react'
import type { ComponentProps } from 'react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

export function SearchInput({ className, ...props }: ComponentProps<typeof Input>) {
  return (
    <>
      <SearchIcon aria-hidden="true" className="pointer-events-none absolute left-3 size-5 text-muted-foreground" />
      <Input
        autoComplete="off"
        spellCheck={false}
        placeholder="Search"
        className={cn('h-10 rounded-full bg-surface pl-11 text-base focus-visible:bg-surface-hover', className)}
        {...props}
      />
    </>
  )
}
