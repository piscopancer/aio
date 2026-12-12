import type { ComponentProps } from 'react'
import { ClearButton } from '@/components/ui/clear-button'
import { SearchInput } from '@/components/ui/search-input'
import { Shortcut } from '@/components/ui/shortcut'
import { cn } from '@/lib/utils'

export function LibrarySearchField({
  label,
  query,
  onQueryChange,
  className,
  autoFocus,
  ref,
  shortcutKeys,
  'aria-keyshortcuts': keyShortcuts,
}: {
  label: string
  query: string
  onQueryChange: (query: string) => void
  className?: string
  shortcutKeys?: readonly string[]
} & Pick<ComponentProps<typeof SearchInput>, 'autoFocus' | 'ref' | 'aria-keyshortcuts'>) {
  return (
    <div className={cn('group/search relative flex w-64 min-w-0 items-center', className)}>
      <SearchInput
        ref={ref}
        autoFocus={autoFocus}
        value={query}
        aria-label={label}
        aria-keyshortcuts={keyShortcuts}
        onChange={(event) => onQueryChange(event.target.value)}
        className={cn(
          'border-0 bg-foreground/5 pr-9 focus-visible:bg-foreground/10',
          shortcutKeys !== undefined && (query === '' ? 'pr-24 focus:pr-4' : 'pr-28 focus:pr-9'),
        )}
      />
      {shortcutKeys !== undefined && (
        <Shortcut
          keys={shortcutKeys}
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute group-has-[input:focus]/search:hidden',
            query === '' ? 'right-3' : 'right-10',
          )}
        />
      )}
      {query !== '' && <ClearButton onClear={() => onQueryChange('')} />}
    </div>
  )
}
