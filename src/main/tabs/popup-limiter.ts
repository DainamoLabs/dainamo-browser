/**
 * Electron has no popup blocker and does not tell us whether `window.open` came from a user
 * gesture, so a page could open tabs in a loop. This limits popups per opener tab with two
 * sliding windows: a short burst limit and a longer sustained limit.
 */
export interface PopupLimits {
  readonly burst: number
  readonly burstWindowMs: number
  readonly sustained: number
  readonly sustainedWindowMs: number
}

export const DEFAULT_POPUP_LIMITS: PopupLimits = {
  burst: 2,
  burstWindowMs: 1_000,
  sustained: 6,
  sustainedWindowMs: 30_000,
}

/** Cap on popups across all tabs of one window. */
export const WINDOW_POPUP_LIMITS: PopupLimits = {
  burst: 4,
  burstWindowMs: 1_000,
  sustained: 20,
  sustainedWindowMs: 60_000,
}

export interface PopupLimiter {
  /** Records a popup attempt for `openerId`; returns false if it must be blocked. */
  tryAcquire(openerId: number, now: number): boolean
  forget(openerId: number): void
}

export function createPopupLimiter(limits: PopupLimits = DEFAULT_POPUP_LIMITS): PopupLimiter {
  const history = new Map<number, number[]>()
  return {
    tryAcquire(openerId, now) {
      const recent = (history.get(openerId) ?? []).filter((t) => now - t < limits.sustainedWindowMs)
      const inBurst = recent.filter((t) => now - t < limits.burstWindowMs).length
      const allowed = inBurst < limits.burst && recent.length < limits.sustained
      if (allowed) recent.push(now)
      history.set(openerId, recent)
      return allowed
    },
    forget(openerId) {
      history.delete(openerId)
    },
  }
}
