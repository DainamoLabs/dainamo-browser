import { create } from 'zustand'
import type { TabId } from '@shared/ipc/contract'

/** Unsent address-bar text of one tab, and the error from its last failed submission. */
export interface AddressDraft {
  readonly text: string
  readonly error: string | null
}

interface AddressDraftsStore {
  readonly drafts: ReadonlyMap<TabId, AddressDraft>
}

/**
 * Address-bar drafts per tab, so switching tabs and back restores what was being typed.
 * This is UI-local editing state; the committed URL always comes from the main process.
 */
export const useAddressDrafts = create<AddressDraftsStore>(() => ({ drafts: new Map() }))

export function setAddressDraft(tabId: TabId, draft: AddressDraft): void {
  useAddressDrafts.setState(({ drafts }) => ({ drafts: new Map(drafts).set(tabId, draft) }))
}

/** Drops a tab's draft; with `ifText`, only if the draft still holds exactly that text. */
export function clearAddressDraft(tabId: TabId, ifText?: string): void {
  useAddressDrafts.setState(({ drafts }) => {
    const draft = drafts.get(tabId)
    if (draft === undefined || (ifText !== undefined && draft.text !== ifText)) return {}
    const next = new Map(drafts)
    next.delete(tabId)
    return { drafts: next }
  })
}

/** Forgets drafts of tabs that no longer exist. */
export function pruneAddressDrafts(liveTabIds: readonly TabId[]): void {
  useAddressDrafts.setState(({ drafts }) => {
    const live = new Set(liveTabIds)
    if ([...drafts.keys()].every((id) => live.has(id))) return {}
    return { drafts: new Map([...drafts].filter(([id]) => live.has(id))) }
  })
}
