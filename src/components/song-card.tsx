import type { ReactNode } from 'react'

/** A year tag as typed: empty, or four digits. */
export const YEAR_PATTERN = /^\d{4}$/

/** Keeps only the digits of typed text, for the year and number fields. */
export const digitsOf = (text: string) => text.replace(/\D/g, '')

/** Layout for the song artwork and tag fields. */
export function SongCard({ children }: { children: ReactNode }) {
  return <div className="flex gap-5">{children}</div>
}
