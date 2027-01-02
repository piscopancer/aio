import { CheckIcon, DownloadIcon, InfoIcon, ListEndIcon, type LucideIcon, OctagonAlertIcon } from 'lucide-react'
import { createElement, Fragment, type ReactNode } from 'react'
import { type ExternalToast, type ToasterProps, toast } from 'sonner'
import type { AddOutcome, DownloadId, TrackId } from '@/bindings'
import type { DownloadOrigin } from '@/lib/download-dialog-history'
import {
  DownloadLocationAction,
  type DownloadLabel,
  DownloadText,
  type PlaylistLabel,
  PlaylistLink,
  PlaylistSongAction,
  SongFolderAction,
  type SongLabel,
  SongLink,
} from '@/components/media-text'
import { reportError } from '@/lib/errors'
import { plural } from '@/lib/format'
import { errorMessage } from '@/lib/ipc'

/** Every toast uses an outline icon, either for its status or for the action it announces. */
const outline = (icon: LucideIcon) => createElement(icon, { className: 'size-4', 'aria-hidden': true })
const problem = outline(OctagonAlertIcon)
export const toastIcons = {
  success: outline(CheckIcon),
  info: outline(InfoIcon),
  error: problem,
  warning: problem,
} satisfies ToasterProps['icons']

const downloadIcon = outline(DownloadIcon)
const queueIcon = outline(ListEndIcon)

export const chapterEndMessage = errorMessage({ type: 'chapters', reason: 'outsideTrack' })

export const errorContext = {
  lyrics: 'Copying the lyrics',
  files: (count: number) => count === 1 ? 'Copying the song file' : 'Copying the song files',
  titles: (count: number) => count === 1 ? 'Copying the song title and artist' : 'Copying song titles and artists',
}

function message(...parts: ReactNode[]) {
  return createElement(Fragment, null, ...parts)
}

export function createToasts(options?: Omit<ExternalToast, 'icon'>, onNavigate?: () => void) {
  const queueOptions = { ...options, icon: queueIcon }

  function linkedToast(render: (onOpen: () => void) => ReturnType<typeof toast.success>) {
    const id = render(onNavigate ?? (() => toast.dismiss(id)))
    return id
  }

  function songToast(prefix: string, song: SongLabel, action?: typeof SongFolderAction) {
    return linkedToast(onOpen => toast.success(message(prefix, createElement(SongLink, { ...song, onOpen })), {
      ...options,
      ...(action && { action: createElement(action, { id: song.id, onOpen }) }),
    }))
  }

  return {
    downloading: (song: DownloadLabel, id: DownloadId | null, origin?: DownloadOrigin) =>
      linkedToast(onOpen => toast(message('Downloading ', createElement(DownloadText, song)), {
        ...options,
        icon: downloadIcon,
        action: createElement(DownloadLocationAction, { id, origin, onOpen }),
      })),
    downloaded: (song: SongLabel) => songToast('Downloaded ', song, SongFolderAction),
    downloadFailed(song: DownloadLabel, error: unknown) {
      const suffix = ' failed'
      reportError(error, {
        text: song.title + suffix,
        content: message(createElement(DownloadText, song), suffix),
      }, options)
    },
    queued: (count: number) => toast(`Queued ${plural(count, 'song')}`, queueOptions),
    enqueued: (count: number) => toast.success(`Added ${plural(count, 'song')} to queue`, queueOptions),
    saved: (song: SongLabel) => song.title.trim()
      ? songToast('Saved ', { ...song, title: song.title.trim() })
      : toast.success('Saved the song', options),
    playlist(playlist: PlaylistLabel, { added, skipped }: AddOutcome, firstTrackId?: TrackId) {
      return linkedToast(onOpen => {
        const link = createElement(PlaylistLink, { ...playlist, onOpen })
        if (skipped === 0) return toast.success(message('Added to ', link), {
          ...options,
          action: createElement(PlaylistSongAction, { id: playlist.id, trackId: firstTrackId, onOpen }),
        })
        if (added === 0) return toast.info(message('Already in ', link), options)
        return toast.success(message(`Added ${plural(added, 'song')} to `, link, `, skipped ${skipped} already there`), options)
      })
    },
    imported(added: number, skipped: number, failed: number) {
      const result = [`Imported ${plural(added, 'song')}`]
      if (skipped) result.push(`skipped ${skipped}`)
      if (failed) result.push(`failed ${failed}`)
      const notify = failed ? toast.error : added ? toast.success : toast.info
      return notify(result.join(', '), options)
    },
    invalidChapter: (message: HTMLInputElement['validationMessage']) => toast.error(message, options),
    failure: (error: unknown, context?: string) => reportError(error, context, options),
  }
}

export const toasts = createToasts()
