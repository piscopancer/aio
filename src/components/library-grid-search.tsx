import { use } from 'react'
import { LibrarySearchField } from '@/components/library-search-field'
import { ScrollContainerContext } from '@/lib/virtual'

export function LibraryGridSearch({
  title,
  query,
  onQueryChange,
}: {
  title: 'Artists' | 'Albums'
  query: string
  onQueryChange: (query: string) => void
}) {
  const scrollElement = use(ScrollContainerContext)
  const label = `Search ${title.toLowerCase()}`
  const updateQuery = (text: string) => {
    onQueryChange(text)
    scrollElement?.scrollTo({ top: 0 })
  }

  return (
    <header className="sticky top-0 z-20 flex items-center justify-between gap-4 bg-surface px-6 pt-6 pb-4">
      <h1 className="shrink-0 text-3xl font-bold">{title}</h1>
      <LibrarySearchField label={label} query={query} onQueryChange={updateQuery} />
    </header>
  )
}
