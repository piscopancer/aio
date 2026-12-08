import { getCurrentWindow } from '@tauri-apps/api/window'
import { useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { isDownloadLink } from '@/components/service-icon'
import {
  setCreatingPlaylist,
  toggleFullscreenLyrics,
  toggleLyricsCover,
  togglePanel,
  toggleSidebar,
  useLayout,
} from '@/lib/layout'
import { useLocatePlaying } from '@/lib/locate'
import { currentItem, nextRepeat, player, usePlayer } from '@/lib/player'
import { queries, queryClient } from '@/lib/query'
import { editTrack } from '@/lib/track-editor'

export const SEARCH_INPUT_ID = 'library-search'
export const DOWNLOAD_MORE_KEYS = ['Ctrl', 'D'] as const

export function isDownloadMoreShortcut(event: KeyboardEvent) {
  return (
    !event.defaultPrevented &&
    !event.repeat &&
    event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    !event.metaKey &&
    event.code === `Key${DOWNLOAD_MORE_KEYS[1]}`
  )
}

/** `MouseEvent.button` values of the side buttons most mice have. */
const MouseButton = { back: 3, forward: 4 } as const
const VOLUME_STEP = 5

/** Whether the key press lands in a field the user types into, an editor such as the lyrics one included. */
function editsText(target: EventTarget | null) {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  )
}

/** Switches the window between full screen and its normal frame. */
async function toggleFullscreen() {
  const window = getCurrentWindow()
  await window.setFullscreen(!(await window.isFullscreen()))
}

/** Browser-like window shortcuts and no native context menu; zoom (Ctrl + wheel, Ctrl + plus, minus, 0) is the webview's own, see `zoomHotkeysEnabled`. */
export function useAppShortcuts(openDownloadMore: () => void, openSongLink: (link: string) => void) {
  const { history } = useRouter()
  const locatePlaying = useLocatePlaying()

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const ctrlOnly = event.ctrlKey && !event.shiftKey && !event.altKey
      if (
        ctrlOnly &&
        !event.metaKey &&
        (event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
        !event.defaultPrevented &&
        !editsText(event.target)
      ) {
        event.preventDefault()
        player.adjustVolume(event.key === 'ArrowUp' ? VOLUME_STEP : -VOLUME_STEP)
        return
      }
      if (event.repeat) return
      if (
        ctrlOnly &&
        !event.metaKey &&
        event.code === 'KeyI' &&
        !event.defaultPrevented &&
        !editsText(event.target) &&
        useLayout.getState().panel === 'lyrics'
      ) {
        event.preventDefault()
        toggleLyricsCover()
        return
      }
      if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault()
        if (event.key === 'ArrowLeft') history.back()
        else history.forward()
        return
      }
      // the key's place, not its letter, so the shortcut works in any keyboard layout
      if (event.ctrlKey && !event.shiftKey && !event.altKey && event.code === 'KeyB') {
        event.preventDefault()
        toggleSidebar()
        return
      }
      // what the second caption button does: fill the screen's work area, or go back to the window's own size
      if (event.altKey && !event.ctrlKey && !event.shiftKey && event.key === 'Enter') {
        event.preventDefault()
        void getCurrentWindow().toggleMaximize()
        return
      }
      if (event.key === 'F11') {
        event.preventDefault()
        void toggleFullscreen()
        return
      }
      // in a text field Ctrl with an arrow moves the caret by words, so the player leaves it alone there
      if (ctrlOnly && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !editsText(event.target)) {
        event.preventDefault()
        if (event.key === 'ArrowLeft') player.previous()
        else player.next()
        return
      }
      // with Ctrl, so a plain Space stays with whatever has focus, a space in a text field or a press of a button
      if (ctrlOnly && event.code === 'Space') {
        event.preventDefault()
        player.toggle()
        return
      }
      if (ctrlOnly && event.code === 'KeyM') {
        event.preventDefault()
        player.setMuted(!usePlayer.getState().muted)
        return
      }
      if (isDownloadMoreShortcut(event)) {
        event.preventDefault()
        openDownloadMore()
        return
      }
      if (ctrlOnly && !event.metaKey && event.code === 'KeyV' && !event.defaultPrevented && !editsText(event.target)) {
        event.preventDefault()
        void queryClient.fetchQuery(queries.clipboardText()).then((text) => {
          const link = text?.trim() ?? ''
          if (isDownloadLink(link)) openSongLink(link)
        })
        return
      }
      // the webview would open a new window instead
      if (ctrlOnly && event.code === 'KeyN') {
        event.preventDefault()
        setCreatingPlaylist(true)
        return
      }
      if (ctrlOnly && event.code === 'KeyJ') {
        event.preventDefault()
        locatePlaying()
        return
      }
      if (ctrlOnly && event.code === 'KeyE') {
        event.preventDefault()
        const playing = currentItem(usePlayer.getState())?.track
        if (playing !== undefined) editTrack(playing)
        return
      }
      if (ctrlOnly && event.code === 'KeyS') {
        event.preventDefault()
        player.setShuffle(!usePlayer.getState().shuffle)
        return
      }
      if (ctrlOnly && event.code === 'KeyR') {
        event.preventDefault()
        player.setRepeat(nextRepeat[usePlayer.getState().repeat])
        return
      }
      if (event.ctrlKey && !event.altKey && event.code === 'KeyL') {
        event.preventDefault()
        if (event.shiftKey) toggleFullscreenLyrics()
        else togglePanel('lyrics')
        return
      }
      if (event.ctrlKey && !event.shiftKey && !event.altKey && event.code === 'KeyF') {
        event.preventDefault()
        const search = document.getElementById(SEARCH_INPUT_ID)
        if (search instanceof HTMLInputElement) {
          search.focus()
          search.select()
        }
        return
      }
    }
    const onMouseUp = (event: MouseEvent) => {
      if (event.button === MouseButton.back) history.back()
      else if (event.button === MouseButton.forward) history.forward()
      else return
      event.preventDefault()
    }
    // the webview's own menu (save link, inspect) makes no sense in the app; text fields keep it for copy and paste, and dev builds keep it behind Shift for the inspector
    const onContextMenu = (event: MouseEvent) => {
      const editable = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement
      if (!editable && !(import.meta.env.DEV && event.shiftKey)) event.preventDefault()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('mouseup', onMouseUp)
    window.addEventListener('contextmenu', onContextMenu)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('mouseup', onMouseUp)
      window.removeEventListener('contextmenu', onContextMenu)
    }
  }, [history, locatePlaying, openDownloadMore, openSongLink])
}
