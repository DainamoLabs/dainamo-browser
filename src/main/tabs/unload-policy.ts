/**
 * What main does when a page's `beforeunload` handler objects to being unloaded (Electron's
 * `will-prevent-unload`; D-081). Pure, so it can be unit-tested; `Tab` applies it.
 */

/** A browser-side action that unloads the page, recorded so it can be repeated on Leave. */
export type LeaveAction =
  | { readonly kind: 'load'; readonly url: string; readonly typed: boolean }
  | { readonly kind: 'reload'; readonly bypassCache: boolean }
  | { readonly kind: 'back' }
  | { readonly kind: 'forward' }
  | { readonly kind: 'close' }

/**
 * Why the page is being unloaded: a discard under memory pressure (D-081), the window
 * closing or the app quitting (`leave`, asked tab by tab), or anything else (`user`: a
 * browser action such as a typed address, Reload, Back, closing the tab, or a navigation
 * the page started).
 */
export type UnloadPurpose = 'discard' | 'leave' | 'user'

/**
 * `proceed`: call `preventDefault()`, the page unloads. `keep`: let the objection stand,
 * the page stays (a discard). `ask`: let it stand for now and ask the user "Leave site?".
 */
export type UnloadVerdict = 'proceed' | 'keep' | 'ask'

export interface UnloadState {
  readonly purpose: UnloadPurpose
  /**
   * Main saw the user act on this document (a mouse button, key or touch through
   * `input-event`).
   */
  readonly userActed: boolean
  /**
   * Discards only: the page had sticky user activation before the unload started (read in
   * an isolated world, D-081). Covers input main does not see (cross-origin frames).
   */
  readonly pageWasActive: boolean
  /** The user chose Leave for this page: its next objection is ignored once. */
  readonly bypass: boolean
}

/**
 * Chrome's rule: a page may only object to being unloaded once the user has acted on it,
 * so a page cannot trap a user who never touched it. Electron asks the page on
 * `close({ waitForBeforeUnload: true })` without that check, and that call even gives the
 * page user activation (D-081), so main applies the rule itself: a page the user never
 * acted on unloads anyway. A discard never asks the user: an objection from a page the
 * user used keeps the tab. Otherwise the user is asked, unless they already chose Leave.
 */
export function unloadVerdict(state: UnloadState): UnloadVerdict {
  if (state.purpose === 'discard') {
    return state.userActed || state.pageWasActive ? 'keep' : 'proceed'
  }
  if (state.bypass || !state.userActed) return 'proceed'
  return 'ask'
}

/** A recorded browser action counts for an objection arriving within this long. */
export const PENDING_LEAVE_MS = 10_000

/** The action an objection at `now` belongs to, if it was recorded recently enough. */
export function pendingLeave(
  recorded: { readonly action: LeaveAction; readonly at: number } | null,
  now: number,
): LeaveAction | null {
  if (recorded === null || now - recorded.at > PENDING_LEAVE_MS || now < recorded.at) return null
  return recorded.action
}

/** The "Leave site?" box: fixed text, nothing from the page. Stay is the default. */
export const LEAVE_DIALOG = {
  type: 'question',
  buttons: ['Leave', 'Stay'],
  defaultId: 1,
  cancelId: 1,
  noLink: true,
  message: 'Leave site?',
  detail: 'Changes you made may not be saved.',
} as const

/** The response index of Leave in `LEAVE_DIALOG`. */
export const LEAVE_RESPONSE = 0

/** Whether a `showMessageBox` response means Leave. */
export function choseLeave(response: unknown): boolean {
  return response === LEAVE_RESPONSE
}

/**
 * Keys that never give a page user activation in Chromium: modifier and lock keys on their
 * own (the Cmd of Cmd+W reaches the page before the shortcut is consumed) and Escape.
 */
const NON_ACTIVATING_KEYS: ReadonlySet<string> = new Set([
  'Alt',
  'AltGraph',
  'CapsLock',
  'Control',
  'Escape',
  'Fn',
  'FnLock',
  'Hyper',
  'Meta',
  'NumLock',
  'OS',
  'ScrollLock',
  'Shift',
  'Super',
  'Symbol',
  'SymbolLock',
])

/** The parts of an Electron `input-event` this reads (`key` exists at run time, D-066). */
export interface ActivationInput {
  readonly type: string
  readonly key?: unknown
}

/**
 * Whether an input event reaching the page is the user acting on it (D-081), as Chromium
 * grants user activation: a mouse button pressed, a key pressed other than a modifier
 * alone or Escape, a touch ended or a tap. A key press whose key is unknown counts (the
 * safe side: the page may then ask before it is left).
 */
export function activatesPage(input: ActivationInput): boolean {
  switch (input.type) {
    case 'mouseDown':
    case 'touchEnd':
    case 'gestureTap':
      return true
    case 'rawKeyDown':
    case 'keyDown':
      return typeof input.key !== 'string' || !NON_ACTIVATING_KEYS.has(input.key)
    default:
      return false
  }
}
