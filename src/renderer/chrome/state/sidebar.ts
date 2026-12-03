import { create } from 'zustand'
import type { AiSidebarState } from '@shared/ipc/contract'
import { AI_SIDEBAR_WIDTH } from '@shared/settings/schema'
import { bridge } from '../bridge'
import { clampSidebarWidth } from '../layout/sidebar-width'

interface SidebarStore extends AiSidebarState {
  /**
   * Open in this window only, without the saved setting: Ask AI from a private window's
   * new-tab page (D-128). Closing the sidebar clears it.
   */
  readonly openHere: boolean
}

/** Mirror of main's AI sidebar state (kept in settings, shared by every window). */
export const useSidebar = create<SidebarStore>(() => ({
  open: false,
  width: AI_SIDEBAR_WIDTH.default,
  openHere: false,
}))

/** Whether the sidebar shows in this window: the saved state, or opened here only. */
export const selectSidebarShown = (state: SidebarStore): boolean => state.open || state.openHere

/** Opens the sidebar in this window without saving it (D-128). */
export function openSidebarHere(): void {
  useSidebar.setState({ openHere: true })
}

/** Mirrors main's sidebar state into the store. Returns a cleanup function. */
export function syncSidebar(): () => void {
  let receivedPush = false
  const unsubscribe = bridge.sidebar.onStateChanged((state) => {
    receivedPush = true
    useSidebar.setState(state)
  })
  bridge.sidebar
    .getState()
    .then((state) => {
      if (!receivedPush) useSidebar.setState(state)
    })
    .catch((error: unknown) => {
      console.error('[sidebar] initial state unavailable', error)
    })
  return unsubscribe
}

export function setSidebarOpen(open: boolean): void {
  if (!open) useSidebar.setState({ openHere: false })
  bridge.sidebar.setOpen(open).catch((error: unknown) => {
    console.error('[sidebar] setOpen failed', { open }, error)
  })
}

/** Persists a width the user chose; main echoes it back as the new state. */
export function saveSidebarWidth(width: number): void {
  const clamped = clampSidebarWidth(width)
  // Shown at once; main's event confirms it (or a refusal is logged and main's value stays).
  useSidebar.setState({ width: clamped })
  bridge.sidebar.setWidth(clamped).catch((error: unknown) => {
    console.error('[sidebar] setWidth failed', { width: clamped }, error)
  })
}
