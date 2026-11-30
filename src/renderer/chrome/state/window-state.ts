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
}))

/** Mirrors the main process's window state into the store. Returns a cleanup function. */
export function syncWindowState(): () => void {
  const unsubscribe = bridge.window.onStateChanged((state) => {
    useWindowState.setState({ ...state, ready: true })
  })
  bridge.window
    .getState()
    .then((state) => {
      useWindowState.setState({ ...state, ready: true })
    })
    .catch((error: unknown) => {
      console.error('[window-state] initial state unavailable', error)
    })
  return unsubscribe
}
