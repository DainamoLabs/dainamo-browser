import { create } from 'zustand'
import type { WindowState } from '@shared/ipc/contract'
import { bridge } from '../bridge'

interface WindowStateStore extends WindowState {
  /** False until the first state arrives from the main process. */
  readonly ready: boolean
}

export const useWindowState = create<WindowStateStore>(() => ({
  ready: false,
  isMaximized: false,
  isFullScreen: false,
  isFocused: true,
  isPrivate: false,
}))

/** Private windows get a slightly different frame surface (chrome.css), set on the root. */
function applyWindowKind(isPrivate: boolean): void {
  document.documentElement.dataset.window = isPrivate ? 'private' : 'regular'
}

/** Mirrors the main process's window state into the store. Returns a cleanup function. */
export function syncWindowState(): () => void {
  const unsubscribe = bridge.window.onStateChanged((state) => {
    applyWindowKind(state.isPrivate)
    useWindowState.setState({ ...state, ready: true })
  })
  bridge.window
    .getState()
    .then((state) => {
      applyWindowKind(state.isPrivate)
      useWindowState.setState({ ...state, ready: true })
    })
    .catch((error: unknown) => {
      console.error('[window-state] initial state unavailable', error)
    })
  return unsubscribe
}
