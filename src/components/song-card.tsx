import type { ReactNode } from 'react'

/** Layout for the song artwork and tag fields. */
export function SongCard({ children }: { children: ReactNode }) {
  return <div className="flex gap-5">{children}</div>
}
