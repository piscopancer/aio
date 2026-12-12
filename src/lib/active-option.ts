import { useEffect, useRef } from 'react'

export function useActiveOptionList(active: number | null) {
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    listRef.current?.querySelector('[data-active=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active])
  return listRef
}
