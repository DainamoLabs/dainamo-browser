import { OrganizerRejection, type TabOrganizer } from '../../ai/tab-organizer/tab-organizer'
import { IpcRejection, type IpcRouter } from '../router'

export interface TabOrganizerHandlerDeps {
  readonly organizer: Pick<TabOrganizer, 'state' | 'start' | 'cancel' | 'apply'>
  /** Whether `uiId` is a browser window's UI (the contract already allows the browser UI only). */
  readonly isWindow: (uiId: number) => boolean
  /** Whether the window of browser UI `uiId` has the focus (the user is in it). */
  readonly isFocused: (uiId: number) => boolean
  readonly now?: () => number
  /** Least time between two starts or applies of one window (D-129). */
  readonly minIntervalMs?: number
}

/** At most one start or apply per window per second (D-129). */
export const TAB_ORGANIZER_INTERVAL_MS = 1000

/**
 * The tab organizer panel's intents (P3-4, D-154). The contract allows them to the browser UI
 * only; the sender's webContents id is its window's key, so a window only ever reads and
 * answers its own panel, which binds only that window's tabs. Starting a request and applying
 * a proposal need the window to have the focus and are taken at most once a second, so a
 * compromised browser UI cannot drive them without the user in front of it; and they act only
 * on the state main issued (`id`), with edits that may only narrow it.
 */
export function registerTabOrganizerHandlers(
  router: IpcRouter,
  deps: TabOrganizerHandlerDeps,
): void {
  const now = deps.now ?? Date.now
  const minInterval = deps.minIntervalMs ?? TAB_ORGANIZER_INTERVAL_MS
  /** When each window last started, and last applied (pruned as entries expire). */
  const last = new Map<string, number>()

  const tooSoon = (uiId: number, intent: 'start' | 'apply'): boolean => {
    const key = `${String(uiId)}:${intent}`
    const at = now()
    for (const [id, time] of last) if (at - time >= minInterval) last.delete(id)
    if (last.has(key)) return true
    last.set(key, at)
    return false
  }

  const windowOf = (senderId: number): number => {
    if (!deps.isWindow(senderId)) throw new IpcRejection('forbidden', 'not a browser window')
    return senderId
  }

  /** The user is in this window: start and apply are the user's clicks. */
  const focusedWindowOf = (senderId: number): number => {
    const uiId = windowOf(senderId)
    if (!deps.isFocused(uiId)) throw new IpcRejection('forbidden', 'the window is not focused')
    return uiId
  }

  router.handle('tab-organizer:get-state', (_request, { senderId }) =>
    deps.organizer.state(windowOf(senderId)),
  )

  router.handle('tab-organizer:start', ({ id, remember }, { senderId }) => {
    const uiId = focusedWindowOf(senderId)
    if (tooSoon(uiId, 'start')) return { outcome: 'too-soon' as const }
    return { outcome: deps.organizer.start(uiId, id, remember) }
  })

  // Closing the panel is always allowed: it can only stop or drop something.
  router.handle('tab-organizer:cancel', ({ id }, { senderId }) => {
    deps.organizer.cancel(windowOf(senderId), id)
  })

  router.handle('tab-organizer:apply', ({ id, groups }, { senderId }) => {
    const uiId = focusedWindowOf(senderId)
    if (tooSoon(uiId, 'apply')) return { outcome: 'too-soon' as const }
    try {
      return { outcome: deps.organizer.apply(uiId, id, groups) }
    } catch (error) {
      if (error instanceof OrganizerRejection) {
        throw new IpcRejection('invalid-request', 'the edits do not match the proposal')
      }
      throw error
    }
  })
}
