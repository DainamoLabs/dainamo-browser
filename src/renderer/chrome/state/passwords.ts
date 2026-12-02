import { create } from 'zustand'
import type { LoginAccounts, LoginTabState, TabId } from '@shared/ipc/contract'
import { bridge } from '../bridge'
import { selectActiveTab, useTabs } from './tabs'

interface PasswordsStore {
  /** Main's latest password state per tab of this window (D17). */
  readonly states: ReadonlyMap<TabId, LoginTabState>
  /** The tab whose login chooser is open, and what it lists. */
  readonly chooser: { readonly tabId: TabId; readonly accounts: LoginAccounts | null } | null
  /** What the last fill did, shown in the chooser. */
  readonly fillOutcome: 'no-field' | 'refused' | null
}

/** Mirror of main's per-tab password state; the chooser's open state is UI-local. */
export const usePasswords = create<PasswordsStore>(() => ({
  states: new Map(),
  chooser: null,
  fillOutcome: null,
}))

function store(state: LoginTabState) {
  usePasswords.setState((current) => {
    const states = new Map(current.states)
    states.set(state.tabId, state)
    return { states }
  })
}

function report(action: string) {
  return (error: unknown) => {
    // Never a user name or password: only what failed.
    console.error(`[passwords] ${action} failed`, error)
  }
}

function refresh(tabId: TabId) {
  bridge.passwords.getTabState(tabId).then(store, report('reading the password state'))
}

/** Opens the key button's chooser: the user names saved for the tab's page. */
export function openLoginChooser(tabId: TabId): void {
  usePasswords.setState({ chooser: { tabId, accounts: null }, fillOutcome: null })
  bridge.passwords.accounts(tabId).then((accounts) => {
    if (usePasswords.getState().chooser?.tabId !== tabId) return
    usePasswords.setState({ chooser: { tabId, accounts } })
  }, report('listing saved logins'))
}

export function closeLoginChooser(): void {
  usePasswords.setState({ chooser: null, fillOutcome: null })
}

/** Fills login `loginId` into the tab's page (main checks it belongs there). */
export function fillLogin(tabId: TabId, loginId: number): void {
  bridge.passwords.fill(tabId, loginId).then(({ outcome }) => {
    if (outcome === 'filled') closeLoginChooser()
    else usePasswords.setState({ fillOutcome: outcome })
  }, report('filling a login'))
}

export function resolveLoginOffer(
  tabId: TabId,
  offerId: number,
  action: 'save' | 'never' | 'dismiss',
): void {
  bridge.passwords.resolveOffer(tabId, offerId, action).catch(report('answering the offer'))
}

/**
 * Follows main's events, and asks again whenever the active tab or its page changes. Returns
 * a cleanup function.
 */
export function syncPasswords(): () => void {
  const unsubscribe = bridge.passwords.onTabStateChanged(store)
  let last: { id: TabId; url: string } | null = null
  const follow = () => {
    const snapshot = useTabs.getState()
    const { states } = usePasswords.getState()
    if ([...states.keys()].some((id) => !snapshot.tabs.some((tab) => tab.id === id))) {
      usePasswords.setState({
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
