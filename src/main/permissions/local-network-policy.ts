import { isPermissionOrigin, type PermissionDecision } from '@shared/permissions'
import {
  addressSpaceOfHost,
  addressSpaceOfUrl,
  isIpLiteralHost,
  type AddressSpace,
} from '@shared/security/local-network'
import { INTERNAL_SCHEME } from '@shared/internal-url'
import { PDF_VIEWER_ORIGIN } from '@shared/security/navigation-policy'
import { originOf } from '@shared/url-origin'

/**
 * Local network access (docs/security.md, "Local network access"; D-060, D-061): a public
 * site may not reach this machine or the local network (a router's admin page, a printer, a
 * development server, a service on localhost) unless the user allowed that site. Pure, so it
 * can be unit-tested; the Electron glue is `local-network-gate.ts`.
 */

/** Where a URL's host is, by name or address literal (overridable in tests). */
export type AddressSpaceOf = (url: string) => AddressSpace | null

/** The user's remembered answer for a top-level origin. */
export type LocalNetworkDecisionOf = (origin: string) => PermissionDecision | undefined

/** A request, as Electron's `onBeforeRequest` describes it. */
export interface LocalNetworkRequest {
  readonly url: string
  readonly method: string
  readonly resourceType: string
  /**
   * The origin that issued the request (kept across redirects); undefined for requests the
   * browser started itself (typed addresses, bookmarks, restored tabs).
   */
  readonly initiatorOrigin: string | undefined
  /** The tab's committed top-level URL; undefined when the request has no webContents. */
  readonly topUrl: string | undefined
}

export type LocalNetworkVerdict =
  | { readonly kind: 'allow' }
  | { readonly kind: 'block'; readonly reason: LocalNetworkBlockReason }
  | { readonly kind: 'prompt'; readonly origin: string }

export type LocalNetworkBlockReason =
  /** The user blocked the site. */
  | 'blocked'
  /** The site cannot be asked: plain http (permissions need a secure context, D-032). */
  | 'insecure-origin'
  /** A frame (or opaque origin) other than the top-level site asked (the D-032 rule). */
  | 'cross-origin-frame'
  /** No tab to ask in (a service worker): only a stored allow counts. */
  | 'no-tab'
  /** A non-GET top-level navigation (a form post) from a public page: only a stored allow. */
  | 'navigation'

/**
 * What main learned about addresses, beyond names (D-078). Both only ever make a request more
 * local: a name that is local stays local whatever it resolves to.
 */
export interface AddressFacts {
  /**
   * The target's address space from its resolved or connected address, for a target whose
   * name is public (`checksAddresses`). Undefined: judge the target by its name.
   */
  readonly target?: AddressSpace
  /**
   * The address space documents of an origin were served from in this tab (sticky public:
   * see `local-network-gate.ts`), for requesters whose name is public. Undefined: by name.
   */
  readonly requesterOf?: (origin: string) => AddressSpace | undefined
}

const ALLOW: LocalNetworkVerdict = { kind: 'allow' }

/** Schemes whose URLs (and origins) have a network host that can be classified. */
const NETWORK_SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:'])

const isNetworkUrl = (origin: string): boolean => {
  try {
    return NETWORK_SCHEMES.has(new URL(origin).protocol)
  } catch {
    return false
  }
}

/** Whether an initiator origin is a local file page (`file://`; Chromium's LNA treats it as local). */
const isFileOrigin = (origin: string): boolean => origin.startsWith('file:')

/**
 * Decides one request:
 *
 * - Requests to public targets, and requests the browser starts itself, are allowed.
 * - Internal pages (`dainamo://`), pages served from a local address and local files
 *   (`file:`) may reach local targets.
 * - Who asks is the request's initiator origin. An opaque initiator (`"null"`: a sandboxed,
 *   `srcdoc` or `data:` frame) counts as public whatever page it is in: a third-party frame
 *   on a local page can create one, so it must not inherit the page's address space. Only
 *   the PDF viewer (an extension origin, D-047) counts as the tab's top-level page.
 * - A public requester reaching a local target needs the top-level site's "local network"
 *   permission: subresources, fetch/XHR, iframes, WebSockets, workers' requests and
 *   redirects into the local network alike. Only the top-level site's own frames can ask; a
 *   cross-origin (or opaque) frame is refused without a prompt.
 * - Top-level GET navigations are allowed: a link the user clicks, or a page sending the user
 *   to a local address, shows that address in the address bar and the leaving page cannot
 *   read the response (Electron 45 does not say whether a navigation had a user gesture, so
 *   a link click and a script navigation look the same). Other top-level navigations (form
 *   posts) need a stored allow and never prompt: the page that would be asked is leaving.
 *   Exception (D-079): a public page navigating to its own origin whose address turned out
 *   local is DNS rebinding (the address bar shows a public name, and the page's other
 *   windows of that origin could read the result), so it is refused like a form post.
 * - `facts` adds what main knows about addresses (D-078): a public name that resolves or
 *   connects to a local address is a local target, and a requester whose documents in this
 *   tab came from a local address (an intranet site under a public name) is a local page.
 */
export function evaluateLocalNetworkRequest(
  request: LocalNetworkRequest,
  decisionOf: LocalNetworkDecisionOf,
  spaceOf: AddressSpaceOf = addressSpaceOfUrl,
  facts: AddressFacts = {},
): LocalNetworkVerdict {
  const byName = spaceOf(request.url)
  if (byName === null) return ALLOW
  const target = byName === 'public' ? (facts.target ?? 'public') : byName
  if (target === 'public') return ALLOW
  const initiator = request.initiatorOrigin
  if (initiator === undefined) return ALLOW
  if (initiator.startsWith(`${INTERNAL_SCHEME}://`)) return ALLOW

  const initiatorIsNetwork = isNetworkUrl(initiator)
  const topUrl = request.topUrl
  // A network page's space: by name, or where its documents came from when the name is public.
  const pageSpace = (url: string): AddressSpace => {
    const space = spaceOf(url) ?? 'public'
    if (space !== 'public' || facts.requesterOf === undefined) return space
    const origin = originOf(url)
    return (origin === null ? undefined : facts.requesterOf(origin)) ?? 'public'
  }
  let requesterSpace: AddressSpace
  if (initiatorIsNetwork) {
    requesterSpace = pageSpace(initiator)
  } else if (isFileOrigin(initiator)) {
    requesterSpace = 'local'
  } else if (initiator === PDF_VIEWER_ORIGIN && topUrl !== undefined) {
    // The PDF viewer counts as the page it shows a PDF in.
    if (topUrl.startsWith(`${INTERNAL_SCHEME}://`)) return ALLOW
    if (isFileOrigin(topUrl)) requesterSpace = 'local'
    else requesterSpace = isNetworkUrl(topUrl) ? pageSpace(topUrl) : 'public'
  } else {
    // Opaque ("null") and every other origin: public, and never the top-level site.
    requesterSpace = 'public'
  }
  if (requesterSpace !== 'public') return ALLOW

  const stored = (origin: string | null) => (origin === null ? undefined : decisionOf(origin))

  if (request.resourceType === 'mainFrame') {
    const rebinding =
      byName === 'public' && initiatorIsNetwork && originOf(initiator) === originOf(request.url)
    if ((request.method === 'GET' || request.method === 'HEAD') && !rebinding) return ALLOW
    return stored(initiatorIsNetwork ? originOf(initiator) : null) === 'allow'
      ? ALLOW
      : { kind: 'block', reason: 'navigation' }
  }

  if (topUrl === undefined) {
    return stored(initiatorIsNetwork ? originOf(initiator) : null) === 'allow'
      ? ALLOW
      : { kind: 'block', reason: 'no-tab' }
  }

  const top = originOf(topUrl)
  if (top === null || !initiatorIsNetwork || originOf(initiator) !== top) {
    return { kind: 'block', reason: 'cross-origin-frame' }
  }
  if (!isPermissionOrigin(top)) return { kind: 'block', reason: 'insecure-origin' }
  const decision = decisionOf(top)
  if (decision === 'allow') return ALLOW
  if (decision === 'block') return { kind: 'block', reason: 'blocked' }
  return { kind: 'prompt', origin: top }
}

/**
 * Whether a request's resolved and connected addresses are checked (D-078): its host is a
 * name, and that name alone is public. Address literals and local names are already judged
 * exactly by `addressSpaceOfHost`. Deliberately the plain classification, without the e2e
 * public-origin override: the fixtures it reclassifies are literals or `localhost`.
 */
export function checksAddresses(url: string): boolean {
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    return false
  }
  return host !== '' && !isIpLiteralHost(host) && addressSpaceOfHost(host) === 'public'
}

/** Most origins `testPublicOrigins` accepts. */
const MAX_TEST_PUBLIC_ORIGINS = 8

/**
 * Origins the e2e tests treat as public although they are served from 127.0.0.1 (a fixture
 * standing in for a public website): `DAINAMO_E2E_PUBLIC_ORIGINS`, comma-separated http(s)
 * origins. Read once at startup, and only in unpackaged builds: a packaged app ignores it,
 * and pages can reach neither the environment nor this list. It can only reclassify exact
 * origins (scheme, host and port), so a fixture can play a public site.
 */
export function testPublicOrigins(
  env: Readonly<Record<string, string | undefined>>,
  isPackaged: boolean,
): ReadonlySet<string> {
  const value = env.DAINAMO_E2E_PUBLIC_ORIGINS
  if (isPackaged || value === undefined || value.length > 2000) return new Set()
  const origins = value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => /^https?:\/\//.test(part) && originOf(part) === part)
  return new Set(origins.slice(0, MAX_TEST_PUBLIC_ORIGINS))
}

/** `addressSpaceOfUrl`, with the given exact origins classified as public. */
export function addressSpaceWith(publicOrigins: ReadonlySet<string>): AddressSpaceOf {
  if (publicOrigins.size === 0) return addressSpaceOfUrl
  return (url) => {
    const origin = originOf(url)
    return origin !== null && publicOrigins.has(origin) ? 'public' : addressSpaceOfUrl(url)
  }
}

/** Most host names `testRebindingHosts` accepts. */
const MAX_TEST_REBINDING_HOSTS = 8

/**
 * Host names whose resolution the e2e tests make look public although they connect to
 * 127.0.0.1 (`--host-resolver-rules`): the first, public answer of a DNS rebinding attack, so
 * the tests can show that the connected-address check catches the second (D-078).
 * `DAINAMO_E2E_REBINDING_HOSTS`, comma-separated names; unpackaged builds only, as
 * `testPublicOrigins`.
 */
export function testRebindingHosts(
  env: Readonly<Record<string, string | undefined>>,
  isPackaged: boolean,
): ReadonlySet<string> {
  const value = env.DAINAMO_E2E_REBINDING_HOSTS
  if (isPackaged || value === undefined || value.length > 1000) return new Set()
  const hosts = value
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(part))
  return new Set(hosts.slice(0, MAX_TEST_REBINDING_HOSTS))
}
