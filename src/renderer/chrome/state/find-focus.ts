import { create } from 'zustand'
import type { TabId } from '@shared/ipc/contract'
import { bridge } from '../bridge'

interface FindFocusStore {
  /** The tab whose find bar input should take the focus once it shows, or null. */
  readonly tabId: TabId | null
}

/**
 * Cmd/Ctrl+F asks for the find bar's input to be focused. The request can arrive before
 * the tab snapshot that opens the bar, so it waits here until the bar renders.
 */
export const useFindFocus = create<FindFocusStore>(() => ({ tabId: null }))

export function clearFindFocus(): void {
  useFindFocus.setState({ tabId: null })
}

/** Listens for focus requests from the main process. Returns a cleanup function. */
export function syncFindFocus(): () => void {
  return bridge.browser.onFocusFindBar((tabId) => {
    useFindFocus.setState({ tabId })
  })
}
