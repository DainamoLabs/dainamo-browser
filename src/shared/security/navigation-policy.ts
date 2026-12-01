import { INTERNAL_SCHEME, parseInternalUrl } from '../internal-url'

/**
 * Decides renderer-initiated navigations and redirects in tab webContents
 * (docs/security.md, "Navigation"). Browser-initiated loads (address bar, UI commands,
 * session restore) go through `loadURL` and are not subject to this policy.
 */
export type NavigationDecision =
  | { readonly action: 'allow' }
  | { readonly action: 'deny'; readonly reason: string }
  /** A non-web scheme (mailto:, tel:, app links) the OS may handle after user confirmation. */
  | { readonly action: 'external'; readonly url: string }

export interface NavigationRequest {
  /** URL of the document that initiated the navigation (empty if unknown). */
  readonly sourceUrl: string
  readonly targetUrl: string
  readonly isMainFrame: boolean
}

const WEB_SCHEMES = new Set(['http:', 'https:'])

/** Schemes that must never be reachable from a renderer-initiated navigation. */
const FORBIDDEN_SCHEMES = new Set([
  'file:',
  'javascript:',
  'chrome:',
  'chrome-extension:',
  'chrome-untrusted:',
  'devtools:',
  'view-source:',
  'filesystem:',
  'blob:',
  'ws:',
  'wss:',
])

/** Schemes we may hand to the OS (after confirmation, M3). Everything else is denied. */
const EXTERNAL_SCHEMES = new Set(['mailto:', 'tel:', 'sms:', 'facetime:', 'zoommtg:', 'msteams:'])

/** Whether `url` uses a scheme the OS may handle after user confirmation. */
export function isExternalSchemeUrl(url: string): boolean {
  const scheme = schemeOf(url)
  return scheme !== null && EXTERNAL_SCHEMES.has(scheme)
}

/**
 * Chromium's built-in PDF viewer, which Electron ships as a component extension (D-047). Its
 * page is put in a tab by the browser itself (not a renderer navigation); the viewer then
 * loads the document into a frame of its own origin, which this policy must let through.
 */
export const PDF_VIEWER_ORIGIN = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai'

/**
 * `scheme://host` of a URL with a host, or null. (WHATWG `URL.origin` is opaque for schemes
 * it does not know, such as chrome-extension:, so it is built from the parts.)
 */
function hostOriginOf(url: string): string | null {
  try {
    const { protocol, host } = new URL(url)
    return host === '' ? null : `${protocol}//${host}`
  } catch {
    return null
  }
}

/** Whether `url` is a page or frame of the built-in PDF viewer. */
export function isPdfViewerUrl(url: string): boolean {
  return url.startsWith('chrome-extension:') && hostOriginOf(url) === PDF_VIEWER_ORIGIN
}

const allow: NavigationDecision = { action: 'allow' }
const deny = (reason: string): NavigationDecision => ({ action: 'deny', reason })

function schemeOf(url: string): string | null {
  try {
    return new URL(url).protocol
  } catch {
    return null
  }
}

export function evaluateNavigation(request: NavigationRequest): NavigationDecision {
  const target = schemeOf(request.targetUrl)
  if (target === null) return deny('unparseable target URL')

  if (WEB_SCHEMES.has(target)) return allow

  if (target === `${INTERNAL_SCHEME}:`) {
    if (!request.isMainFrame) return deny('internal pages cannot be framed')
    if (schemeOf(request.sourceUrl) !== `${INTERNAL_SCHEME}:`) {
      return deny('web content cannot navigate to internal pages')
    }
    if (parseInternalUrl(request.targetUrl) === null) return deny('unknown internal page')
    return allow
  }

  if (target === 'about:') {
    return request.targetUrl === 'about:blank' || request.targetUrl === 'about:srcdoc'
      ? allow
      : deny('only about:blank and about:srcdoc are allowed')
  }

  // Chromium blocks top-level data: navigations from web content; we mirror that for frames
  // too only at the top level, since data: subframes are common on the web.
  if (target === 'data:') {
    return request.isMainFrame ? deny('top-level data: navigation') : allow
  }

  // The PDF viewer's own frames: only a subframe, and only from the viewer itself. A web page
  // can never frame or navigate to it, and no extension page ever becomes a tab's document.
  if (
    target === 'chrome-extension:' &&
    !request.isMainFrame &&
    hostOriginOf(request.targetUrl) === PDF_VIEWER_ORIGIN &&
    hostOriginOf(request.sourceUrl) === PDF_VIEWER_ORIGIN
  ) {
    return allow
  }

  if (FORBIDDEN_SCHEMES.has(target)) return deny(`forbidden scheme ${target}`)

  if (EXTERNAL_SCHEMES.has(target)) {
    return request.isMainFrame
      ? { action: 'external', url: request.targetUrl }
      : deny('external protocols cannot be launched from subframes')
  }

  return deny(`unsupported scheme ${target}`)
}

/** Server redirects may only lead to web URLs. */
export function evaluateRedirect(targetUrl: string): NavigationDecision {
  const target = schemeOf(targetUrl)
  if (target !== null && WEB_SCHEMES.has(target)) return allow
  return deny(`redirect to ${target ?? 'unparseable URL'}`)
}
