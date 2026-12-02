import { create } from 'zustand'
import type { AdblockTabState, TabId } from '@shared/ipc/contract'
import { bridge } from '../bridge'
import { selectActiveTab, useTabs } from './tabs'

interface ShieldStore {
  /** Main's latest shield state per tab of this window (D15). */
  readonly states: ReadonlyMap<TabId, AdblockTabState>
  /** The tab whose shield panel is open, or null. */
  readonly panelTabId: TabId | null
}

/** Mirror of main's per-tab ad blocking state; the panel's open state is UI-local. */
export const useShield = create<ShieldStore>(() => ({ states: new Map(), panelTabId: null }))

function store(state: AdblockTabState) {
  useShield.setState((current) => {
    const states = new Map(current.states)
    states.set(state.tabId, state)
    return { states }
  })
}

function report(action: string) {
  return (error: unknown) => {
    console.error(`[adblock] ${action} failed`, error)
  }
}

/** Asks main for a tab's shield (when it becomes active or its page changes). */
function refresh(tabId: TabId) {
  bridge.adblock.getTabState(tabId).then(store, report('reading the shield'))
}

export function openShieldPanel(tabId: TabId): void {
  useShield.setState({ panelTabId: tabId })
  refresh(tabId)
}

export function closeShieldPanel(): void {
  useShield.setState({ panelTabId: null })
}

/** "Allow ads on this site" (allowed) or block them again; main reloads the tab. */
export function setSiteAllowed(tabId: TabId, allowed: boolean): void {
  bridge.adblock.setSiteAllowed(tabId, allowed).then(store, report('changing the site exception'))
}

/**
 * Follows main's shield events, and asks again whenever the active tab or its page changes
 * (a tab moved in from another window has no state here yet). Returns a cleanup function.
 */
export function syncShield(): () => void {
  const unsubscribe = bridge.adblock.onTabStateChanged(store)
  let last: { id: TabId; url: string } | null = null
  const follow = () => {
    const snapshot = useTabs.getState()
    const { states } = useShield.getState()
    if ([...states.keys()].some((id) => !snapshot.tabs.some((tab) => tab.id === id))) {
      // Closed tabs (or tabs moved to another window) leave the mirror.
      useShield.setState({
        states: new Map([...states].filter(([id]) => snapshot.tabs.some((tab) => tab.id === id))),
      })
    }
    const tab = selectActiveTab(snapshot)
    if (tab === null) {
      last = null
      return
    }
    if (last?.id === tab.id && last.url === tab.url) return
    last = { id: tab.id, url: tab.url }
    refresh(tab.id)
  }
  const stopTabs = useTabs.subscribe(follow)
  follow()
  return () => {
    unsubscribe()
    stopTabs()
  }
}
