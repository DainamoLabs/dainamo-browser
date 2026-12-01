import {
  isPermissionOrigin,
  sitePermissionOfCheck,
  sitePermissionsOf,
  type PermissionDecision,
  type SitePermission,
} from '@shared/permissions'
import { originOf } from '@shared/url-origin'

/**
 * The browsing session's permission policy (docs/security.md, "Permissions"; D-032), pure
 * so it can be unit-tested. The Electron glue is in `permission-handlers.ts`.
 */

/** Granted to every web page without a prompt. */
export const GRANTED_TO_WEB_CONTENT: ReadonlySet<string> = new Set([
  'fullscreen',
  'clipboard-sanitized-write',
])

/** Looks up the user's remembered answer. */
export type DecisionLookup = (
  origin: string,
  permission: SitePermission,
) => PermissionDecision | undefined

export interface PermissionRequest {
  readonly permission: string
  /** The tab's committed top-level URL. */
  readonly topUrl: string
  /** The URL of the frame that asked (Electron's `requestingUrl`). */
  readonly requestingUrl: string
  /** For `media`: `video`, `audio`. */
  readonly mediaTypes?: readonly string[]
}

export type RequestVerdict =
  | { readonly kind: 'grant' }
  | { readonly kind: 'deny'; readonly reason: DenyReason }
  | {
      readonly kind: 'prompt'
      readonly origin: string
      /** The permissions still undecided (remembered allows are not asked again). */
      readonly permissions: readonly SitePermission[]
    }

export type DenyReason = 'not-promptable' | 'insecure-origin' | 'cross-origin-frame' | 'blocked'

/**
 * Decides a permission request from a tab's page. Prompts are keyed by the top-level origin
 * and only that origin's own frames may ask: a cross-origin iframe is refused without a
 * prompt, so a third-party embed never borrows the site's name or its stored answer.
 */
export function evaluatePermissionRequest(
  request: PermissionRequest,
  decisionOf: DecisionLookup,
): RequestVerdict {
  if (GRANTED_TO_WEB_CONTENT.has(request.permission)) return { kind: 'grant' }
  const requested = sitePermissionsOf(request.permission, request.mediaTypes)
  if (requested === null) return { kind: 'deny', reason: 'not-promptable' }
  const origin = originOf(request.topUrl)
  if (origin === null || !isPermissionOrigin(origin)) {
    return { kind: 'deny', reason: 'insecure-origin' }
  }
  if (originOf(request.requestingUrl) !== origin) {
    return { kind: 'deny', reason: 'cross-origin-frame' }
  }
  const decisions = requested.map((permission) => decisionOf(origin, permission))
  if (decisions.includes('block')) return { kind: 'deny', reason: 'blocked' }
  const undecided = requested.filter((_permission, index) => decisions[index] === undefined)
  if (undecided.length === 0) return { kind: 'grant' }
  return { kind: 'prompt', origin, permissions: undecided }
}

export interface PermissionCheck {
  readonly permission: string
  /** Electron's `requestingOrigin`. */
  readonly requestingOrigin: string
  /** The top-level origin (Electron's `embeddingOrigin`, else the tab's URL). */
  readonly topOrigin: string | undefined
  readonly mediaType?: string
}

/**
 * Answers a synchronous permission check (`navigator.permissions.query`,
 * `Notification.permission`, …) the same way requests are decided: granted only where a
 * request would be granted without a prompt.
 */
export function evaluatePermissionCheck(
  check: PermissionCheck,
  decisionOf: DecisionLookup,
): boolean {
  if (GRANTED_TO_WEB_CONTENT.has(check.permission)) return true
  const permission = sitePermissionOfCheck(check.permission, check.mediaType)
  if (permission === null || check.topOrigin === undefined) return false
  const top = originOf(check.topOrigin)
  if (top === null || !isPermissionOrigin(top)) return false
  if (originOf(check.requestingOrigin) !== top) return false
  return decisionOf(top, permission) === 'allow'
}
