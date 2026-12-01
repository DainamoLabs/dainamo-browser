import { create } from 'zustand'
import type { AiSidebarState } from '@shared/ipc/contract'
import { AI_SIDEBAR_WIDTH } from '@shared/settings/schema'
import { bridge } from '../bridge'
import { clampSidebarWidth } from '../layout/sidebar-width'

/** Mirror of main's AI sidebar state (kept in settings, shared by every window). */
export const useSidebar = create<AiSidebarState>(() => ({
  open: false,
  width: AI_SIDEBAR_WIDTH.default,
}))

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
