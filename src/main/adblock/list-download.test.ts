import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createUpdateStateFile, downloadList, isHttpsUrl, type FetchLike } from './list-download'
import { DownloadError } from './list-updater'

const URL = 'https://easylist.to/easylist/easylist.txt'
const never = new AbortController().signal

const respond = (body: string | Uint8Array | null, init: ResponseInit = {}): FetchLike =>
  vi.fn<FetchLike>(() => Promise.resolve(new Response(body, init)))

const reason = (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (error: unknown) => (error instanceof DownloadError ? error.reason : String(error)),
  )

describe('downloadList (D-096)', () => {
  it('fetches once with no redirects, credentials or cache, and normalizes line ends', async () => {
    const fetch = respond('[Adblock Plus]\r\n||a^\r\n')
    await expect(downloadList(fetch, URL, 1000, never, isHttpsUrl)).resolves.toBe(
      '[Adblock Plus]\n||a^\n',
    )
    expect(fetch).toHaveBeenCalledWith(URL, {
      signal: expect.any(AbortSignal) as AbortSignal,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    })
  })

  it('refuses URLs that are not allowed without fetching', async () => {
    const fetch = respond('x')
    expect(
      await reason(downloadList(fetch, 'http://easylist.to/x.txt', 10, never, isHttpsUrl)),
    ).toBe('invalid')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('bounds the size by the declared length and by what arrives', async () => {
    expect(
      await reason(
        downloadList(
          respond('x', { headers: { 'content-length': '11' } }),
          URL,
          10,
          never,
          isHttpsUrl,
        ),
      ),
    ).toBe('too-large')
    expect(await reason(downloadList(respond('x'.repeat(11)), URL, 10, never, isHttpsUrl))).toBe(
      'too-large',
    )
    await expect(
      downloadList(respond('x'.repeat(10)), URL, 10, never, isHttpsUrl),
    ).resolves.toHaveLength(10)
  })

  it.each([
    ['status', respond('gone', { status: 404 })],
    ['status', respond(null, { status: 204 })],
    ['network', vi.fn<FetchLike>(() => Promise.reject(new TypeError('redirect')))],
    ['invalid', respond(new Uint8Array([0xff, 0xfe, 0x00]))],
  ])('fails with %s', async (expected, fetch) => {
    expect(await reason(downloadList(fetch, URL, 1000, never, isHttpsUrl))).toBe(expected)
  })

  it('stops when cancelled or too slow', async () => {
    const hanging = vi.fn<FetchLike>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            reject(new Error('aborted'))
          })
        }),
    )
    const abort = new AbortController()
    const cancelled = reason(downloadList(hanging, URL, 10, abort.signal, isHttpsUrl))
    abort.abort()
    expect(await cancelled).toBe('network')
    expect(await reason(downloadList(hanging, URL, 10, never, isHttpsUrl, 5))).toBe('network')
  })
})

describe('update state file', () => {
  let dir: string | null = null
  afterEach(async () => {
    if (dir !== null) await rm(dir, { recursive: true, force: true })
    dir = null
  })

  it('round-trips atomically, and reads a missing or damaged file as never checked', async () => {
    dir = await mkdtemp(join(tmpdir(), 'dainamo-update-'))
    const path = join(dir, 'adblock', 'update-state.json')
    const file = createUpdateStateFile(path)
    await expect(file.read()).resolves.toEqual({ lastCheckAt: null, lastOutcome: null })
    await file.write({ lastCheckAt: 5, lastOutcome: 'unchanged' })
    await expect(file.read()).resolves.toEqual({ lastCheckAt: 5, lastOutcome: 'unchanged' })
    expect(await readdir(join(dir, 'adblock'))).toEqual(['update-state.json'])
    for (const damaged of ['{', 'null', '[1]', '{"lastCheckAt":"x","lastOutcome":"hacked"}']) {
      await writeFile(path, damaged)
      await expect(file.read()).resolves.toEqual({ lastCheckAt: null, lastOutcome: null })
    }
  })
})
