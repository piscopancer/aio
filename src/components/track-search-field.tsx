import { type ReactNode, useState } from 'react'
import type { PlaybackContext } from '@/bindings'
import { LibrarySearchField } from '@/components/library-search-field'
import { contextKey } from '@/lib/player'

export function useTrackSearch(context: PlaybackContext) {
  const key = contextKey(context)
  const [search, setSearch] = useState({ key, query: '' })
  if (search.key !== key) setSearch({ key, query: '' })
  return [search.key === key ? search.query : '', (query: string) => setSearch({ key, query })] as const
}

export function TrackSearchActions({
  query,
  onQueryChange,
  children,
}: {
  query: string
  onQueryChange: (query: string) => void
  children?: ReactNode
}) {
  return (
    <div className="ml-auto flex max-w-full items-center gap-3 [&>button]:text-base [&>button]:font-normal">
      {children}
      <LibrarySearchField label="Search songs" query={query} onQueryChange={onQueryChange} />
    </div>
  )
}
