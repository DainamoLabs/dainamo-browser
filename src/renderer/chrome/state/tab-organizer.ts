import { create } from 'zustand'
import type { TabOrganizerEdits, TabOrganizerState } from '@shared/ipc/contract'
import { bridge } from '../bridge'

interface TabOrganizerStore {
  /** Main's panel for this window (P3-4): main owns it, the panel renders it. */
  readonly state: TabOrganizerState
  /** Why the last click did nothing (a click too soon after another), or null. */
  readonly notice: string | null
}

export const useTabOrganizer = create<TabOrganizerStore>(() => ({
  state: { status: 'idle' },
  notice: null,
}))

function report(action: string) {
  return (error: unknown) => {
    console.error(`[tab-organizer] ${action} failed`, error)
    useTabOrganizer.setState({ notice: 'That did not work. Try again.' })
  }
}

function store(state: TabOrganizerState) {
  useTabOrganizer.setState({ state, notice: null })
}

/** "Send to <provider>" on the remote confirmation. */
export async function startOrganizing(id: number, remember: boolean): Promise<void> {
  try {
    const { outcome } = await bridge.tabOrganizer.start(id, remember)
    if (outcome === 'too-soon')
      useTabOrganizer.setState({ notice: 'Wait a moment, then try again.' })
  } catch (error) {
    report('starting')(error)
  }
}

/** Closes the panel (Cancel, Close, Esc). */
export function closeOrganizer(id: number): void {
  bridge.tabOrganizer.cancel(id).catch(report('closing'))
}

/** Applies the proposal as the user edited it. */
export async function applyOrganizing(id: number, groups: TabOrganizerEdits): Promise<void> {
  try {
    const { outcome } = await bridge.tabOrganizer.apply(id, groups)
    if (outcome === 'too-soon')
      useTabOrganizer.setState({ notice: 'Wait a moment, then try again.' })
  } catch (error) {
    report('applying')(error)
  }
}

/** Follows main's panel state for this window. Returns a cleanup function. */
export function syncTabOrganizer(): () => void {
  let changed = false
  const unsubscribe = bridge.tabOrganizer.onStateChanged((state) => {
    changed = true
    store(state)
  })
  bridge.tabOrganizer
    .getState()
    .then((state) => {
      // An event may overtake the first read; the read must not undo it.
      if (!changed) store(state)
    })
    .catch((error: unknown) => {
      console.error('[tab-organizer] reading the panel failed', error)
    })
  return unsubscribe
}
