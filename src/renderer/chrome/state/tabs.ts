import { create } from 'zustand'
import type { TabState, TabsSnapshot } from '@shared/ipc/contract'
import { bridge } from '../bridge'

interface TabsStore extends TabsSnapshot {
  /** False until the first snapshot arrives from the main process. */
  readonly ready: boolean
}

/** Mirror of the main process's tab snapshot. Never mutate it locally; send intents instead. */
export const useTabs = create<TabsStore>(() => ({
  ready: false,
  tabs: [],
  activeTabId: null,
}))

/** The active tab's state, or null when there is none. */
export function selectActiveTab(state: TabsSnapshot): TabState | null {
  return state.tabs.find((tab) => tab.id === state.activeTabId) ?? null
}

/** Mirrors the main process's tab snapshots into the store. Returns a cleanup function. */
export function syncTabs(): () => void {
  // A pushed snapshot is always at least as new as the getState() reply, so once one has
  // arrived the (possibly older) initial reply is ignored.
  let receivedPush = false
  const unsubscribe = bridge.tabs.onStateChanged((snapshot) => {
    receivedPush = true
    useTabs.setState({ ...snapshot, ready: true })
  })
  bridge.tabs
    .getState()
    .then((snapshot) => {
      if (!receivedPush) useTabs.setState({ ...snapshot, ready: true })
    })
    .catch((error: unknown) => {
      console.error('[tabs] initial tab state unavailable', error)
    })
  return unsubscribe
}
