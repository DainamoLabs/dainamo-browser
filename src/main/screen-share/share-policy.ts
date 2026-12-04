import { isPermissionOrigin } from '@shared/permissions'
import { originOf } from '@shared/url-origin'

/**
 * Who may ask to share the screen (D18, D-156), pure so it can be unit-tested. The Electron
 * glue is in `screen-sharing.ts`.
 */

/** A `display-capture` permission request, as main sees it before showing the picker. */
export interface ShareRequestFacts {
  /** The webContents is a tab's (not the browser UI, an overlay or a hidden renderer). */
  readonly isTab: boolean
  /** The tab's committed top-level URL. */
  readonly topUrl: string
  /** The URL of the frame that asked (Electron's `requestingUrl`). */
  readonly requestingUrl: string
  /**
   * The origin of the frame that asked (Electron's `securityOrigin`). It differs from the
   * URL's for a sandboxed frame (an opaque origin) at a same-origin URL; absent, the request
   * is refused.
   */
  readonly requestingOrigin: string | undefined
  /** Its window shows the tab and no "Leave site?" dialog about it is up (D-081). */
  readonly tabShown: boolean
  /** The tab's window has the focus. */
  readonly windowFocused: boolean
  /** The window already shows a picker. */
  readonly pickerOpen: boolean
  /** The page was refused or cancelled a moment ago (D-157's cooldown). */
  readonly coolingDown: boolean
}

export type ShareDenyReason =
  | 'not-a-tab'
  | 'insecure-origin'
  | 'cross-origin-frame'
  | 'not-shown'
  | 'window-not-focused'
  | 'busy'
  | 'cooling-down'
  | 'no-user-gesture'

export type ShareVerdict =
  | { readonly kind: 'ask'; readonly origin: string }
  | { readonly kind: 'deny'; readonly reason: ShareDenyReason }

/**
 * Decides whether a tab's page may see the picker. Only a secure top-level origin (https, or
 * http on loopback; never `dainamo:` or any other scheme) and its own frames may ask, as for
 * the camera and microphone (D-032): a cross-origin iframe is refused, so an embed never asks
 * in the site's name. The tab must be the one its focused window shows, and one picker per
 * window at a time. The user gesture is checked separately (it needs the page, D-156).
 */
export function evaluateShareRequest(facts: ShareRequestFacts): ShareVerdict {
  if (!facts.isTab) return { kind: 'deny', reason: 'not-a-tab' }
  const origin = originOf(facts.topUrl)
  if (origin === null || !isPermissionOrigin(origin)) {
    return { kind: 'deny', reason: 'insecure-origin' }
  }
  if (
    originOf(facts.requestingUrl) !== origin ||
    facts.requestingOrigin === undefined ||
    originOf(facts.requestingOrigin) !== origin
  ) {
    return { kind: 'deny', reason: 'cross-origin-frame' }
  }
  if (!facts.tabShown) return { kind: 'deny', reason: 'not-shown' }
  if (!facts.windowFocused) return { kind: 'deny', reason: 'window-not-focused' }
  if (facts.pickerOpen) return { kind: 'deny', reason: 'busy' }
  if (facts.coolingDown) return { kind: 'deny', reason: 'cooling-down' }
  return { kind: 'ask', origin }
}

/** Electron's display-media request (`setDisplayMediaRequestHandler`), the parts checked. */
export interface DisplayMediaFacts {
  /** The webContents of `request.frame`, or undefined when the frame is gone. */
  readonly contentsId: number | undefined
  /** `request.frame.url`. */
  readonly frameUrl: string
  /** `request.frame.origin`: `"null"` for an opaque origin (a sandboxed frame). */
  readonly frameOrigin: string
  /** `request.securityOrigin`. */
  readonly securityOrigin: string
  readonly videoRequested: boolean
  readonly userGesture: boolean
}

/** What the user chose in the picker, as main armed it just before granting (D-156). */
export interface ArmedChoice {
  readonly contentsId: number
  /** The origin the picker named. */
  readonly origin: string
}

export type GrantDenyReason =
  | 'not-armed'
  | 'frame-gone'
  | 'other-contents'
  | 'cross-origin-frame'
  | 'no-video'
  | 'no-user-gesture'

/**
 * Whether the display-media request Electron makes right after the permission was granted is
 * the one the user answered: the same tab, a frame of the origin the picker named, video
 * asked for, and a user gesture when the page called (Electron's own flag, authoritative).
 */
export function checkGrant(
  facts: DisplayMediaFacts,
  armed: ArmedChoice | null,
): GrantDenyReason | null {
  if (armed === null) return 'not-armed'
  if (facts.contentsId === undefined) return 'frame-gone'
  if (facts.contentsId !== armed.contentsId) return 'other-contents'
  if (
    originOf(facts.frameUrl) !== armed.origin ||
    originOf(facts.frameOrigin) !== armed.origin ||
    originOf(facts.securityOrigin) !== armed.origin
  ) {
    return 'cross-origin-frame'
  }
  if (!facts.videoRequested) return 'no-video'
  if (!facts.userGesture) return 'no-user-gesture'
  return null
}
