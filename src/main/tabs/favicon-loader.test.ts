import { describe, expect, it, vi } from 'vitest'
import type { Logger } from '../logging'
import { createFaviconLoader, toDataUrl, type FaviconFetch } from './favicon-loader'

const log: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
const PAGE = 'https://site.example/'

const respond = (body: ConstructorParameters<typeof Response>[0], type: string, status = 200) =>
  new Response(body, { status, headers: { 'content-type': type } })

const request = (
  fetchIcon: FaviconFetch,
  pageUrl = PAGE,
  signal = new AbortController().signal,
) => ({
  fetchIcon,
  pageUrl,
  signal,
})

/** A body that streams `chunk` forever and records whether it was cancelled. */
const endless = (chunk: Uint8Array) => {
  const state = { pulled: 0, cancelled: false }
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.pulled += chunk.byteLength
      controller.enqueue(chunk)
    },
    cancel() {
      state.cancelled = true
    },
  })
  return { stream, state }
}

describe('toDataUrl', () => {
  it('encodes images', async () => {
    await expect(toDataUrl(respond(png, 'image/png'), 1024)).resolves.toBe(
      `data:image/png;base64,${Buffer.from(png).toString('base64')}`,
    )
  })

  it('rejects non-images, errors, empty and oversized bodies', async () => {
    await expect(toDataUrl(respond('<html>', 'text/html'), 1024)).resolves.toBeNull()
    await expect(toDataUrl(respond(png, 'image/png', 404), 1024)).resolves.toBeNull()
    await expect(toDataUrl(respond(new Uint8Array(), 'image/png'), 1024)).resolves.toBeNull()
    await expect(toDataUrl(respond(new Uint8Array(2048), 'image/png'), 1024)).resolves.toBeNull()
  })

  it('stops reading an undeclared-length body as soon as it exceeds the cap', async () => {
    const { stream, state } = endless(new Uint8Array(512))
    await expect(toDataUrl(respond(stream, 'image/png'), 1024)).resolves.toBeNull()
    expect(state.cancelled).toBe(true)
    expect(state.pulled).toBeLessThan(8 * 1024)
  })
})

describe('favicon loader', () => {
  it('returns the first usable candidate and caches definitive results', async () => {
    const fetchIcon = vi.fn<FaviconFetch>((url) =>
      Promise.resolve(
        url.endsWith('.png') ? respond(png, 'image/png') : respond('x', 'text/plain'),
      ),
    )
    const loader = createFaviconLoader({ log })
    const candidates = ['https://a.example/missing.txt', 'https://a.example/icon.png']

    const first = await loader.load(candidates, request(fetchIcon))
    expect(first).toMatch(/^data:image\/png;base64,/)
    await loader.load(candidates, request(fetchIcon))
    expect(fetchIcon).toHaveBeenCalledTimes(2)
  })

  it('sends no cookies or referrer', async () => {
    const fetchIcon = vi.fn<FaviconFetch>(() => Promise.resolve(respond(png, 'image/png')))
    await createFaviconLoader({ log }).load(['https://a.example/i.png'], request(fetchIcon))
    expect(fetchIcon).toHaveBeenCalledWith(
      'https://a.example/i.png',
      expect.objectContaining({ credentials: 'omit', referrerPolicy: 'no-referrer' }),
    )
  })

  it('does not cache transient failures', async () => {
    const fetchIcon = vi
      .fn<FaviconFetch>()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(respond(png, 'image/png'))
    const loader = createFaviconLoader({ log })
    await expect(loader.load(['https://a.example/i.png'], request(fetchIcon))).resolves.toBeNull()
    await expect(loader.load(['https://a.example/i.png'], request(fetchIcon))).resolves.toMatch(
      /^data:image\/png/,
    )
  })

  it('only fetches private-network icons for pages on private hosts', async () => {
    const fetchIcon = vi.fn<FaviconFetch>(() => Promise.resolve(respond(png, 'image/png')))
    const loader = createFaviconLoader({ log })
    const icons = ['http://192.168.1.1/admin/favicon.ico']
    await expect(loader.load(icons, request(fetchIcon))).resolves.toBeNull()
    expect(fetchIcon).not.toHaveBeenCalled()
    await expect(loader.load(icons, request(fetchIcon, 'http://192.168.1.1/'))).resolves.toMatch(
      /^data:image\/png/,
    )
  })

  it('ignores non-web schemes and accepts inline image data URLs', async () => {
    const fetchIcon = vi.fn<FaviconFetch>()
    const loader = createFaviconLoader({ log })
    await expect(
      loader.load(['file:///etc/icon.png', 'dainamo://ui/x.png'], request(fetchIcon)),
    ).resolves.toBeNull()
    await expect(
      loader.load(['data:image/png;base64,iVBORw0KGgo='], request(fetchIcon)),
    ).resolves.toBe('data:image/png;base64,iVBORw0KGgo=')
    await expect(
      loader.load(['data:text/html,<script>x</script>'], request(fetchIcon)),
    ).resolves.toBeNull()
    expect(fetchIcon).not.toHaveBeenCalled()
  })

  it('stops when the load is aborted', async () => {
    const abort = new AbortController()
    const fetchIcon = vi.fn<FaviconFetch>(() => {
      abort.abort()
      return Promise.reject(new Error('aborted'))
    })
    const loader = createFaviconLoader({ log })
    await expect(
      loader.load(
        ['https://a.example/1.png', 'https://a.example/2.png'],
        request(fetchIcon, PAGE, abort.signal),
      ),
    ).resolves.toBeNull()
    expect(fetchIcon).toHaveBeenCalledTimes(1)
  })
})
