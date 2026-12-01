import { create } from 'zustand'
import type { TabId, TabState, TabsSnapshot } from '@shared/ipc/contract'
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
  groups: [],
}))

/** The active tab's state, or null when there is none. */
export function selectActiveTab(state: TabsSnapshot): TabState | null {
  return state.tabs.find((tab) => tab.id === state.activeTabId) ?? null
}

/** How long `whenActive` waits for the snapshot that makes a tab active. */
const ACTIVE_WAIT_MS = 1_000

/**
 * Runs `run` once `tabId` is the active tab in this mirror. The main process can name a tab
 * it just activated a frame before the snapshot saying so arrives. Gives up after a second.
 */
export function whenActive(tabId: TabId, run: (tab: TabState) => void): void {
  const activeTab = () => {
    const state = useTabs.getState()
    return state.activeTabId === tabId ? selectActiveTab(state) : null
  }
  const now = activeTab()
  if (now !== null) {
    run(now)
    return
  }
  const unsubscribe = useTabs.subscribe(() => {
    const tab = activeTab()
    if (tab === null) return
    unsubscribe()
    clearTimeout(timer)
    run(tab)
  })
  const timer = setTimeout(unsubscribe, ACTIVE_WAIT_MS)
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
