import { ClearButton } from '@/components/ui/clear-button'
import { SearchInput } from '@/components/ui/search-input'
import { cn } from '@/lib/utils'

export function LibrarySearchField({
  label,
  query,
  onQueryChange,
  className,
}: {
  label: string
  query: string
  onQueryChange: (query: string) => void
  className?: string
}) {
  return (
    <div className={cn('relative flex w-64 min-w-0 items-center', className)}>
      <SearchInput
        value={query}
        aria-label={label}
        onChange={(event) => onQueryChange(event.target.value)}
        className="border-0 bg-foreground/5 pr-9 focus-visible:bg-foreground/10"
      />
      {query !== '' && <ClearButton onClear={() => onQueryChange('')} />}
    </div>
  )
}
