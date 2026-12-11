import { CHAPTER_EXTENSIONS, type Track } from '@/bindings'
import { MS_PER_SECOND } from '@/lib/format'

export function supportsChapters(path: Track['path']) {
  const extension = path.split(/[\\/]/).at(-1)?.split('.').at(-1)?.toLowerCase()
  return CHAPTER_EXTENSIONS.some((supported) => supported === extension)
}

const secondsPerMinute = 60

export const chapterTimePattern = String.raw`(?:[0-9]+:)?[0-9]+:[0-5][0-9]`

export function parseChapterTime(text: string) {
  const seconds = text.split(':').reduce((value, part) => value * secondsPerMinute + Number(part), 0)
  return seconds * MS_PER_SECOND
}
