import { net, protocol, type Session } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { INTERNAL_SCHEME, parseInternalUrl, type InternalHost } from '@shared/internal-url'
import { PRODUCTION_CSP } from '@shared/security/csp'
import type { Logger } from '../logging'
import type { WallpaperStore } from '../services/wallpaper'
import type { FaviconStore } from '../storage/favicon-store'
import {
  isWallpaperRequest,
  mimeTypeFor,
  resolveDevProxyUrl,
  resolveFaviconRequest,
  resolveInternalRoute,
  type ProtocolZone,
} from './internal-routes'

/** Must run before the app is ready. */
export function registerInternalScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: INTERNAL_SCHEME,
      // No bypassCSP, no corsEnabled, no service workers: internal pages get the same
      // restrictions as a strict https origin.
      privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true },
    },
  ])
}

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': PRODUCTION_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Opener-Policy': 'same-origin',
  // Keeps web pages from loading internal resources (e.g. probing future favicon endpoints).
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
}

export interface ServeOptions {
  readonly rendererDir: string
  /** Set in development only: internal pages are proxied to the Vite dev server. */
  readonly devServerOrigin: string | undefined
  readonly log: Logger
  /** Serves `/_favicon?url=…` on internal page hosts. */
  readonly favicons: Pick<FaviconStore, 'iconForPage'>
  /** Serves `/_wallpaper` on dainamo://newtab. */
  readonly wallpaper: Pick<WallpaperStore, 'read'>
  /**
   * The `pages` zone serves only these hosts when set: a private window's session has the
   * new-tab and downloads pages and nothing else (D-050).
   */
  readonly hosts?: readonly InternalHost[]
}

/**
 * Favicon bytes come from websites. If one is opened as a document (an SVG can script), the
 * sandbox directive gives it an opaque origin and the CSP blocks everything but its styles.
 */
const FAVICON_CSP = `default-src 'none'; style-src 'unsafe-inline'; sandbox`

/** The wallpaper is a raster image (its type sniffed from its bytes); nothing else may run. */
const IMAGE_CSP = `default-src 'none'; sandbox`

const plain = (status: number, text: string) =>
  new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })

/** Serves the dainamo:// scheme for one session and zone. Returns an unregister function. */
export function serveInternalProtocol(
  target: Session,
  zone: ProtocolZone,
  options: ServeOptions,
): () => void {
  target.protocol.handle(INTERNAL_SCHEME, async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return plain(405, 'Method not allowed')
    if (zone === 'pages' && !servesHost(request.url, options.hosts)) return plain(404, 'Not found')

    const faviconPage = resolveFaviconRequest(request.url, zone)
    if (faviconPage !== null) return serveFavicon(faviconPage, request.method, options)
    if (isWallpaperRequest(request.url, zone)) return serveWallpaper(request, options)

    if (options.devServerOrigin !== undefined) {
      // In development the browser UI loads straight from the dev server, so the `ui` zone
      // serves nothing here.
      const proxied =
        zone === 'pages' ? resolveDevProxyUrl(request.url, options.devServerOrigin) : null
      if (proxied === null) return plain(404, 'Not found')
      return net.fetch(proxied)
    }

    const route = resolveInternalRoute(request.url, zone)
    if (route.kind === 'not-found') return plain(404, 'Not found')
    const contentType = mimeTypeFor(route.file)
    if (contentType === null) return plain(404, 'Not found')

    let body: Buffer
    try {
      body = await readFile(join(options.rendererDir, route.file))
    } catch (error) {
      if (isNotFound(error)) return plain(404, 'Not found')
      options.log.error('failed to read internal resource', { url: request.url, error })
      return plain(500, 'Internal error')
    }

    return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), {
      headers: {
        ...SECURITY_HEADERS,
        'Content-Type': contentType,
        'Cache-Control':
          route.kind === 'asset' ? 'public, max-age=31536000, immutable' : 'no-cache',
      },
    })
  })

  return () => {
    target.protocol.unhandle(INTERNAL_SCHEME)
  }
}

async function serveFavicon(
  pageUrl: string,
  method: string,
  options: ServeOptions,
): Promise<Response> {
  let icon
  try {
    icon = await options.favicons.iconForPage(pageUrl)
  } catch (error) {
    options.log.error('failed to read favicon', { error })
    return plain(500, 'Internal error')
  }
  if (icon === null) return plain(404, 'Not found')
  return new Response(method === 'HEAD' ? null : new Uint8Array(icon.data), {
    headers: {
      ...SECURITY_HEADERS,
      'Content-Security-Policy': FAVICON_CSP,
      'Content-Type': icon.mimeType,
      'Cache-Control': 'private, max-age=300',
    },
  })
}

async function serveWallpaper(request: Request, options: ServeOptions): Promise<Response> {
  let image
  try {
    image = await options.wallpaper.read()
  } catch (error) {
    options.log.error('failed to read the wallpaper', { error })
    return plain(500, 'Internal error')
  }
  if (image === null) return plain(404, 'Not found')
  // The page asks for `?v=<version>`: that URL names these exact bytes, so it may be cached
  // for good. Anything else (no version, or a stale one) must be revalidated every time.
  const asked = new URL(request.url).searchParams.get('v')
  const immutable = asked === image.version
  const { buffer, byteOffset, byteLength } = image.data
  return new Response(
    request.method === 'HEAD' ? null : new Uint8Array(buffer, byteOffset, byteLength),
    {
      headers: {
        ...SECURITY_HEADERS,
        'Content-Security-Policy': IMAGE_CSP,
        'Content-Type': image.type,
        'Cache-Control': immutable ? 'private, max-age=31536000, immutable' : 'no-cache',
      },
    },
  )
}

/** Whether a `pages` zone limited to `hosts` (if it is) serves `url`'s host. */
export function servesHost(url: string, hosts: readonly InternalHost[] | undefined): boolean {
  if (hosts === undefined) return true
  const host = parseInternalUrl(url)
  return host !== null && hosts.includes(host)
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'EISDIR')
  )
}
