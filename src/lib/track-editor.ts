import { create } from 'zustand'
import type { Track } from '@/bindings'

/** The song whose details dialog is open; the dialog lives in the shell, so menus that open it may close at once. */
export const useTrackEditor = create<{ track: Track | null; openTranscription: boolean }>()(() => ({
  track: null,
  openTranscription: false,
}))

/** Opens the details dialog of the playing song. */
export const EDIT_PLAYING_KEYS = ['Ctrl', 'E'] as const

export function editTrack(track: Track, { openTranscription = false } = {}) {
  useTrackEditor.setState({ track, openTranscription })
}

export function closeTrackEditor() {
  useTrackEditor.setState({ track: null, openTranscription: false })
}
