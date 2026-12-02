import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  DownloadError,
  DOWNLOAD_TIMEOUT_MS,
  type UpdateState,
  type UpdateStateFile,
} from './list-updater'

/** What the download needs of `fetch` (Electron's `session.fetch`). */
export type FetchLike = (
  url: string,
  init: {
    readonly signal: AbortSignal
    readonly redirect: 'error'
    readonly credentials: 'omit'
    readonly cache: 'no-store'
  },
) => Promise<Response>

/**
 * Downloads a filter list (D-096): one GET, no redirects, no cookies or other credentials,
 * no cache; at most `maxBytes` (the declared length is checked first, then what arrives) and
 * `timeoutMs`; the body must be UTF-8. `allowUrl` decides which URLs may be fetched (https,
 * or the e2e tests' loopback fixture).
 */
export async function downloadList(
  fetch: FetchLike,
  url: string,
  maxBytes: number,
  signal: AbortSignal,
  allowUrl: (url: string) => boolean,
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
): Promise<string> {
  if (!allowUrl(url)) throw new DownloadError('invalid', 'not an allowed list URL')
  const combined = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  let response: Response
  try {
    response = await fetch(url, {
      signal: combined,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    })
  } catch (error) {
    throw new DownloadError('network', error instanceof Error ? error.message : 'fetch failed')
  }
  if (response.status !== 200) {
    await response.body?.cancel()
    throw new DownloadError('status', `HTTP ${String(response.status)}`)
  }
  const declared = Number(response.headers.get('content-length') ?? Number.NaN)
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel()
    throw new DownloadError('too-large', 'declared length is over the limit')
  }
  const reader = response.body?.getReader()
  if (reader === undefined) throw new DownloadError('invalid', 'no body')
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = (await reader.read()) as { done: boolean; value?: unknown }
      if (done) break
      if (!(value instanceof Uint8Array)) throw new DownloadError('invalid', 'not bytes')
      total += value.length
      if (total > maxBytes) {
        await reader.cancel()
        throw new DownloadError('too-large', 'body is over the limit')
      }
      chunks.push(value)
    }
  } catch (error) {
    if (error instanceof DownloadError) throw error
    throw new DownloadError('network', error instanceof Error ? error.message : 'read failed')
  }
  const body = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.length
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body).replace(/\r\n/g, '\n')
  } catch (error) {
    if (error instanceof TypeError) throw new DownloadError('invalid', 'not UTF-8 text')
    throw error
  }
}

/** Only https list URLs are fetched. */
export const isHttpsUrl = (url: string): boolean => url.startsWith('https://')

const OUTCOMES = new Set(['updated', 'unchanged', 'failed'])

/** The update state as a small JSON file, written with an atomic rename. */
export function createUpdateStateFile(path: string): UpdateStateFile {
  return {
    async read() {
      let text: string
      try {
        text = await readFile(path, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          return { lastCheckAt: null, lastOutcome: null }
        throw error
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch (error) {
        // A damaged file only makes the next check come sooner.
        if (error instanceof SyntaxError) return { lastCheckAt: null, lastOutcome: null }
        throw error
      }
      if (typeof parsed !== 'object' || parsed === null)
        return { lastCheckAt: null, lastOutcome: null }
      const value = parsed as Record<string, unknown>
      const lastCheckAt =
        typeof value.lastCheckAt === 'number' && Number.isFinite(value.lastCheckAt)
          ? value.lastCheckAt
          : null
      const lastOutcome =
        typeof value.lastOutcome === 'string' && OUTCOMES.has(value.lastOutcome)
          ? (value.lastOutcome as UpdateState['lastOutcome'])
          : null
      return { lastCheckAt, lastOutcome }
    },
    async write(state) {
      await mkdir(dirname(path), { recursive: true })
      const temporary = `${path}.${String(process.pid)}.tmp`
      await writeFile(temporary, JSON.stringify(state))
      await rename(temporary, path)
    },
  }
}
