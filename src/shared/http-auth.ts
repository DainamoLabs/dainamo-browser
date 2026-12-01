/**
 * HTTP authentication prompts (docs/architecture.md, "HTTP authentication"; D-046). Pure and
 * Electron-free: which challenges may prompt the user, and the bounds of what the prompt
 * shows and sends back.
 */

/** Longest user name the prompt accepts and main passes on. */
export const MAX_AUTH_USERNAME_LENGTH = 1024
/** Longest password the prompt accepts and main passes on. */
export const MAX_AUTH_PASSWORD_LENGTH = 4096
/** Characters of the server's realm shown, after cleaning (it is untrusted page text). */
export const MAX_AUTH_REALM_LENGTH = 100
/**
 * How long a prompt for a subresource or proxy challenge stays up. Electron says nothing when
 * the page aborts the request (or removes its frame), so an abandoned prompt would otherwise
 * block the tab's later challenges until the next main-frame navigation.
 */
export const AUTH_PROMPT_TIMEOUT_MS = 3 * 60_000
/** How long credentials typed for a committed 401 page wait for the reload that sends them. */
export const AUTH_REPLAY_TTL_MS = 30_000

export interface AuthChallenge {
  /** The URL of the request that was challenged. */
  readonly requestUrl: string
  /** Chromium says the request is a navigation (of the main frame or of a subframe). */
  readonly isNavigation: boolean
  /** The challenge came from a proxy (407), not from the site (401). */
  readonly isProxy: boolean
  /** The tab's committed top-level URL. */
  readonly topLevelUrl: string
  /**
   * The URL the tab's main frame is navigating to (after redirects), or null when no
   * main-frame navigation is under way.
   */
  readonly pendingMainFrameUrl: string | null
}

export type AuthDecision =
  | {
      readonly action: 'prompt'
      /**
       * The challenge is the tab's main-frame navigation: the prompt is shown once the 401
       * page has committed, so the address bar shows the site that asks (D-046).
       */
      readonly mainFrame: boolean
    }
  | { readonly action: 'cancel'; readonly reason: string }

const prompt: AuthDecision = { action: 'prompt', mainFrame: false }
const cancel = (reason: string): AuthDecision => ({ action: 'cancel', reason })

/** `scheme://host[:port]` of a web URL, or null for anything else. */
function webOriginOf(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin
  } catch {
    return null
  }
}

/**
 * Whether a challenge in a tab may show the browser's sign-in prompt (Chrome's rules):
 *
 * - the tab's main-frame navigation: yes (the address bar shows where it goes);
 * - any other request (subresource or subframe) only if it is same-origin with the page the
 *   tab shows: a cross-origin image, script or iframe must never borrow the page's place to
 *   phish for a password, so its challenge is cancelled without a prompt;
 * - proxy challenges: yes for any web request of a web page (the user configured the proxy),
 *   but never for an internal page's own requests;
 * - only http(s) requests.
 */
export function evaluateAuthChallenge(challenge: AuthChallenge): AuthDecision {
  const requestOrigin = webOriginOf(challenge.requestUrl)
  if (requestOrigin === null) return cancel('not a web request')

  // Electron does not say which frame a navigation request is for. A subframe navigating to
  // exactly the URL the main frame is navigating to is taken for the main frame: harmless,
  // since the main frame's own request is then challenged by the same server.
  const isMainFrameNavigation =
    challenge.isNavigation &&
    challenge.pendingMainFrameUrl !== null &&
    challenge.pendingMainFrameUrl === challenge.requestUrl
  if (isMainFrameNavigation) return { action: 'prompt', mainFrame: true }

  const topOrigin = webOriginOf(challenge.topLevelUrl)
  if (topOrigin === null) return cancel('the tab does not show a web page')
  if (challenge.isProxy) return prompt
  if (requestOrigin !== topOrigin) return cancel('cross-origin subresource or frame')
  return prompt
}
