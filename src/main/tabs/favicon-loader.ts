import { urlForLog, type Logger } from '../logging'
import { isPrivateHost } from './private-host'

/**
 * Fetches page favicons in the main process and hands them to the browser UI as data: URLs,
 * so the UI never loads remote images (its CSP allows only 'self' and data:). M4 replaces
 * the in-memory cache with the persistent favicon store.
 *
 * Electron does not fetch favicons itself, so these requests exist only because of this
 * loader, and a page chooses their URLs. They are therefore made as weak as possible
 * (docs/security.md, "Favicons"): no cookies, no referrer, a hard size cap enforced while
 * streaming, and no private-network targets unless the page itself is on a private host.
 */
export type FaviconFetch = (
  url: string,
  init: RequestInit & { signal: AbortSignal },
) => Promise<Response>

export interface FaviconLoaderOptions {
  readonly log: Logger
  readonly maxBytes?: number
  readonly timeoutMs?: number
  readonly cacheSize?: number
}

export interface FaviconRequest {
  readonly fetchIcon: FaviconFetch
  /** Aborts the whole load (the page changed its icon or navigated). */
  readonly signal: AbortSignal
  /** The page declaring the icons; private-network icons are only fetched for private pages. */
  readonly pageUrl: string
}

export interface FaviconLoader {
  /** Resolves the first usable icon among `candidates` (page order), or null. */
  load(candidates: readonly string[], request: FaviconRequest): Promise<string | null>
}

const IMAGE_TYPES = new Set([
  'image/png',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/svg+xml',
  'image/gif',
  'image/jpeg',
  'image/webp',
  'image/avif',
  'image/bmp',
])

const MAX_CANDIDATES = 4

/** A fetch that completed but did not yield a usable icon; safe to cache. */
const NO_ICON = null

export function createFaviconLoader(options: FaviconLoaderOptions): FaviconLoader {
  const maxBytes = options.maxBytes ?? 100 * 1024
  const timeoutMs = options.timeoutMs ?? 5_000
  const cacheSize = options.cacheSize ?? 256
  const cache = new Map<string, string | null>()

  const remember = (url: string, value: string | null) => {
    cache.delete(url)
    cache.set(url, value)
    if (cache.size > cacheSize) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
  }

  async function fetchOne(url: string, request: FaviconRequest): Promise<string | null> {
    if (url.startsWith('data:')) return isImageDataUrl(url, maxBytes) ? url : NO_ICON
    if (!url.startsWith('https://') && !url.startsWith('http://')) return NO_ICON
    if (isPrivateHost(url) && !isPrivateHost(request.pageUrl)) return NO_ICON

    const cached = cache.get(url)
    if (cached !== undefined) return cached

    try {
      const response = await request.fetchIcon(url, {
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'follow',
      })
      const icon = await toDataUrl(response, maxBytes)
      remember(url, icon)
      return icon
    } catch (error) {
      // Network errors, timeouts and aborts may be transient: don't cache them.
      if (!request.signal.aborted) {
        options.log.debug('favicon fetch failed', { url: urlForLog(url), error })
      }
      return NO_ICON
    }
  }

  return {
    async load(candidates, request) {
      for (const url of candidates.slice(0, MAX_CANDIDATES)) {
        if (request.signal.aborted) return NO_ICON
        const icon = await fetchOne(url, request)
        if (icon !== null) return icon
      }
      return NO_ICON
    },
  }
}

/** Converts an HTTP response to a data: URL if it is a reasonably sized image. */
export async function toDataUrl(response: Response, maxBytes: number): Promise<string | null> {
  const type =
    (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (!response.ok || !IMAGE_TYPES.has(type) || declared > maxBytes) {
    await response.body?.cancel()
    return null
  }
  const body = await readCapped(response, maxBytes)
  if (body === null || body.length === 0) return null
  return `data:${type};base64,${body.toString('base64')}`
}

/** Reads a body, giving up (and cancelling the stream) as soon as it exceeds `maxBytes`. */
async function readCapped(response: Response, maxBytes: number): Promise<Buffer | null> {
  if (response.body === null) return Buffer.alloc(0)
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

function isImageDataUrl(url: string, maxBytes: number): boolean {
  const match = /^data:([a-z0-9.+/-]+)[;,]/i.exec(url)
  return (
    match?.[1] !== undefined &&
    IMAGE_TYPES.has(match[1].toLowerCase()) &&
    url.length <= maxBytes * 1.4
  )
}
