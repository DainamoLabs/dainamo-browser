import { INTERNAL_SCHEME, isInternalHost } from '@shared/internal-url'

/**
 * Maps dainamo:// requests to bundled renderer files (docs/architecture.md, "Internal pages").
 *
 * The scheme is registered separately on two sessions, and each only serves its own zone:
 * - `ui`: the browser UI's default session serves only `dainamo://ui/`.
 * - `pages`: the tabs' browsing session serves only the internal page hosts.
 * Tabs therefore cannot even resolve the browser UI document, and vice versa.
 */
export type ProtocolZone = 'ui' | 'pages'

export const BROWSER_UI_HOST = 'ui'
export const BROWSER_UI_URL = `${INTERNAL_SCHEME}://${BROWSER_UI_HOST}/`
/** The address-bar dropdown, shown in its own overlay view (D-040). */
export const SUGGESTIONS_PATH = '/suggestions'
export const SUGGESTIONS_URL = `${INTERNAL_SCHEME}://${BROWSER_UI_HOST}${SUGGESTIONS_PATH}`

export type RouteTarget =
  | { readonly kind: 'document'; readonly file: string }
  | { readonly kind: 'asset'; readonly file: string }
  | { readonly kind: 'not-found' }

const notFound: RouteTarget = { kind: 'not-found' }

/** Vite emits flat, hashed asset names; anything else under /assets/ is rejected. */
const ASSET_PATH = /^\/assets\/([A-Za-z0-9][A-Za-z0-9._-]*)$/

/**
 * Client-side routes inside an internal page (`/`, `/search`, `/a/b`): never files, and
 * never under the reserved `/assets` prefix.
 */
const PAGE_ROUTE = /^\/(?!assets(?:\/|$))(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/?)?$/

function parse(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

/** Resolves a production request to a file relative to the renderer output directory. */
export function resolveInternalRoute(url: string, zone: ProtocolZone): RouteTarget {
  const parsed = parse(url)
  if (parsed?.protocol !== `${INTERNAL_SCHEME}:`) return notFound
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return notFound

  const host = parsed.hostname.toLowerCase()
  const hostAllowed = zone === 'ui' ? host === BROWSER_UI_HOST : isInternalHost(host)
  if (!hostAllowed) return notFound

  const path = parsed.pathname
  if (path.includes('..') || path.includes('%')) return notFound

  const asset = ASSET_PATH.exec(path)
  if (asset?.[1] !== undefined && !asset[1].includes('..')) {
    return { kind: 'asset', file: `assets/${asset[1]}` }
  }

  if (zone === 'ui') {
    if (path === '/' || path === '/index.html')
      return { kind: 'document', file: 'chrome/index.html' }
    return path === SUGGESTIONS_PATH
      ? { kind: 'document', file: 'suggestions/index.html' }
      : notFound
  }
  return PAGE_ROUTE.test(path) ? { kind: 'document', file: 'internal/index.html' } : notFound
}

/** Path of each internal page's favicon endpoint: `/_favicon?url=<page URL>`. */
export const FAVICON_PATH = '/_favicon'

/**
 * The page URL whose stored favicon a request asks for, or null if it is not a favicon
 * request. Served on every internal page host (pages zone only), same-origin with the page
 * that shows it, because internal responses carry `Cross-Origin-Resource-Policy: same-origin`.
 */
export function resolveFaviconRequest(url: string, zone: ProtocolZone): string | null {
  if (zone !== 'pages') return null
  const parsed = parse(url)
  if (parsed?.protocol !== `${INTERNAL_SCHEME}:` || parsed.pathname !== FAVICON_PATH) return null
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return null
  if (!isInternalHost(parsed.hostname.toLowerCase())) return null
  const page = parsed.searchParams.get('url')
  return page === null || page === '' || page.length > 8192 ? null : page
}

/** Path of the new-tab page's wallpaper image (D-024). */
export const WALLPAPER_PATH = '/_wallpaper'

/**
 * Whether a request is for the new-tab wallpaper: `dainamo://newtab/_wallpaper` (any query,
 * e.g. a version), pages zone only. Same-origin with the only page that shows it.
 */
export function isWallpaperRequest(url: string, zone: ProtocolZone): boolean {
  if (zone !== 'pages') return false
  const parsed = parse(url)
  if (parsed?.protocol !== `${INTERNAL_SCHEME}:` || parsed.pathname !== WALLPAPER_PATH) return false
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return false
  return parsed.hostname.toLowerCase() === 'newtab'
}

/**
 * Development: internal pages are proxied to the Vite dev server so HMR works. Documents map
 * to the internal entry; everything else (modules, /@vite/client, /node_modules/…) passes
 * through unchanged. Returns null for requests that must not be served.
 */
export function resolveDevProxyUrl(url: string, devServerOrigin: string): string | null {
  const parsed = parse(url)
  if (parsed?.protocol !== `${INTERNAL_SCHEME}:`) return null
  if (!isInternalHost(parsed.hostname.toLowerCase())) return null
  if (PAGE_ROUTE.test(parsed.pathname)) return `${devServerOrigin}/internal/index.html`
  if (!DEV_PROXY_PREFIXES.some((prefix) => parsed.pathname.startsWith(prefix))) return null
  if (parsed.pathname.includes('..')) return null
  return `${devServerOrigin}${parsed.pathname}${parsed.search}`
}

/**
 * What internal pages legitimately load from the dev server: their own sources, shared UI
 * sources, Vite's client and module endpoints, and pre-bundled dependencies. Everything else
 * (notably Vite's `/__open-in-editor` and other `/__*` middleware) is refused.
 */
const DEV_PROXY_PREFIXES = [
  '/internal/',
  '/ui/',
  '/@vite/',
  '/@react-refresh',
  '/@id/',
  '/@fs/',
  '/node_modules/',
] as const

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

/** Content type by extension; unknown types are refused rather than sniffed. */
export function mimeTypeFor(file: string): string | null {
  const dot = file.lastIndexOf('.')
  if (dot === -1) return null
  return MIME_TYPES[file.slice(dot).toLowerCase()] ?? null
}
