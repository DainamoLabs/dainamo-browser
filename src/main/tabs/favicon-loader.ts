import { urlForLog, type Logger } from '../logging'
import {
  FAVICON_IMAGE_TYPES,
  FAVICON_STORE_LIMITS,
  type FaviconImage,
  type FaviconStore,
  type FaviconStoreLimits,
} from '../storage/favicon-store'
import { isPrivateHost } from './private-host'

/**
 * Fetches page favicons in the main process and hands them to the browser UI as data: URLs,
 * so the UI never loads remote images (its CSP allows only 'self' and data:). Icons are kept
 * in the persistent favicon store, refetched once they are older than `maxAgeMs`, and a stale
 * stored icon is still used when a refetch fails. Each page is linked to the icon it used.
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
  /**
   * The profile's icon store, or null for a private browsing session (D-051): then nothing
   * is read from or written to it, and icons live only in the tabs that show them.
   */
  readonly store: FaviconStore | null
  readonly maxBytes?: number
  readonly timeoutMs?: number
  /** Size of the in-memory cache of URLs that yielded no icon. */
  readonly cacheSize?: number
  /** Stored icons older than this are refetched (default 7 days). */
  readonly maxAgeMs?: number
  /** How much the store may be written to, across all tabs (default 30 writes / 2 MB a minute). */
  readonly writeBudget?: WriteBudget
  /** Store bounds, enforced whenever 4 MB have been written since the last prune. */
  readonly storeLimits?: FaviconStoreLimits
  readonly now?: () => number
}

export interface WriteBudget {
  readonly writes: number
  readonly bytes: number
  readonly windowMs: number
}

const DEFAULT_WRITE_BUDGET: WriteBudget = { writes: 30, bytes: 2 * 1024 * 1024, windowMs: 60_000 }
const PRUNE_EVERY_BYTES = 4 * 1024 * 1024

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
  /** The stored icon of `pageUrl` as a data: URL, or null (nothing is fetched). */
  storedIcon(pageUrl: string): Promise<string | null>
}

const MAX_CANDIDATES = 4

export function createFaviconLoader(options: FaviconLoaderOptions): FaviconLoader {
  const { log, store } = options
  const maxBytes = options.maxBytes ?? 100 * 1024
  const timeoutMs = options.timeoutMs ?? 5_000
  const cacheSize = options.cacheSize ?? 256
  const maxAgeMs = options.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000
  const budget = options.writeBudget ?? DEFAULT_WRITE_BUDGET
  const storeLimits = options.storeLimits ?? FAVICON_STORE_LIMITS
  const now = options.now ?? Date.now
  /** URLs whose fetch completed without a usable icon (not network errors, which may pass). */
  const noIcon = new Set<string>()
  /** Recent store writes, for the write budget. */
  const writes: { at: number; bytes: number }[] = []
  let budgetWarned = false
  let bytesSincePrune = 0

  const rememberNoIcon = (url: string) => {
    noIcon.delete(url)
    noIcon.add(url)
    if (noIcon.size > cacheSize) {
      const oldest = noIcon.values().next().value
      if (oldest !== undefined) noIcon.delete(oldest)
    }
  }

  /**
   * Whether a write of `bytes` fits the budget; records it if so. A page can change its icon
   * as fast as it likes (each one is still shown), but only this much reaches the disk.
   */
  const spend = (bytes: number): boolean => {
    const since = now() - budget.windowMs
    while (writes[0] !== undefined && writes[0].at <= since) writes.shift()
    const spent = writes.reduce((total, write) => total + write.bytes, 0)
    if (writes.length >= budget.writes || spent + bytes > budget.bytes) {
      if (!budgetWarned) log.warn('favicon write budget exhausted; not storing icons for now')
      budgetWarned = true
      return false
    }
    budgetWarned = false
    writes.push({ at: now(), bytes })
    return true
  }

  /** Store failures (e.g. the database closing at quit) must not break the tab. */
  const guarded = async <T>(what: string, run: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      log.warn(`favicon store ${what} failed`, { error })
      return fallback
    }
  }

  interface Found {
    readonly image: FaviconImage
    /** True when the bytes are not in the store yet (or are a refreshed copy). */
    readonly save: boolean
  }

  /** Saves new bytes (if any) and links the page to the icon, within the write budget. */
  async function persist(url: string, found: Found, pageUrl: string): Promise<void> {
    if (store === null) return
    const newBytes = found.save ? found.image.data.byteLength : 0
    if (!spend(newBytes)) return
    if (found.save) await guarded('write', () => store.saveIcon(url, found.image), undefined)
    await guarded('link', () => store.linkPage(pageUrl, url), undefined)
    bytesSincePrune += newBytes
    if (bytesSincePrune >= PRUNE_EVERY_BYTES) {
      bytesSincePrune = 0
      await guarded('prune', () => store.prune(storeLimits), undefined)
    }
  }

  async function find(url: string, request: FaviconRequest): Promise<Found | null> {
    if (url.startsWith('data:')) {
      const image = parseImageDataUrl(url, maxBytes)
      if (image === null) return null
      // Keyed by content hash: if it is stored, it is identical.
      const stored = store === null ? null : await guarded('read', () => store.iconByUrl(url), null)
      return { image, save: stored === null }
    }
    if (!url.startsWith('https://') && !url.startsWith('http://')) return null
    if (isPrivateHost(url) && !isPrivateHost(request.pageUrl)) return null
    if (noIcon.has(url)) return null

    const stored = store === null ? null : await guarded('read', () => store.iconByUrl(url), null)
    if (stored !== null && now() - stored.fetchedAt < maxAgeMs)
      return { image: stored, save: false }

    try {
      const response = await request.fetchIcon(url, {
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'follow',
      })
      const image = await readIcon(response, maxBytes)
      if (image === null) {
        rememberNoIcon(url)
        return null
      }
      return { image, save: true }
    } catch (error) {
      // Network errors, timeouts and aborts may be transient: don't remember them, and fall
      // back to a stale stored copy if there is one.
      if (!request.signal.aborted) {
        log.debug('favicon fetch failed', { url: urlForLog(url), error })
      }
      return stored === null ? null : { image: stored, save: false }
    }
  }

  return {
    async load(candidates, request) {
      // A function, so the check after each await isn't narrowed away by the one before it.
      const aborted = () => request.signal.aborted
      for (const url of candidates.slice(0, MAX_CANDIDATES)) {
        if (aborted()) return null
        const found = await find(url, request)
        if (found === null) continue
        // A page the tab has already left is neither linked nor charged to the budget.
        if (!aborted()) await persist(url, found, request.pageUrl)
        return toDataUrl(found.image)
      }
      return null
    },

    async storedIcon(pageUrl) {
      const stored =
        store === null ? null : await guarded('read', () => store.iconForPage(pageUrl), null)
      return stored === null ? null : toDataUrl(stored)
    },
  }
}

export function toDataUrl(image: FaviconImage): string {
  return `data:${image.mimeType};base64,${Buffer.from(image.data).toString('base64')}`
}

/** Reads an HTTP response as a favicon if it is a reasonably sized image. */
export async function readIcon(response: Response, maxBytes: number): Promise<FaviconImage | null> {
  const type =
    (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (!response.ok || !FAVICON_IMAGE_TYPES.has(type) || declared > maxBytes) {
    await response.body?.cancel()
    return null
  }
  const body = await readCapped(response, maxBytes)
  if (body === null || body.length === 0) return null
  return { mimeType: type, data: body }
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

/** Decodes a page-supplied data: icon if it is a base64 image within the size cap. */
function parseImageDataUrl(url: string, maxBytes: number): FaviconImage | null {
  if (url.length > maxBytes * 1.4) return null
  const match = /^data:([a-z0-9.+/-]+);base64,([a-z0-9+/=\s]*)$/i.exec(url)
  const mimeType = match?.[1]?.toLowerCase()
  if (match?.[2] === undefined || mimeType === undefined || !FAVICON_IMAGE_TYPES.has(mimeType)) {
    return null
  }
  const data = Buffer.from(match[2], 'base64')
  return data.length === 0 || data.length > maxBytes ? null : { mimeType, data }
}
