import { describe, expect, it, vi } from 'vitest'
import type { Logger } from '../logging'
import { createFaviconStore, type FaviconStore } from '../storage/favicon-store'
import { openTestDatabase } from '../storage/testing'
import { createFaviconLoader, readIcon, type FaviconFetch } from './favicon-loader'

const log: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
const newStore = (now?: () => number) => createFaviconStore(openTestDatabase(), now)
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

describe('readIcon', () => {
  it('reads images', async () => {
    const icon = await readIcon(respond(png, 'image/png; charset=binary'), 1024)
    expect(icon?.mimeType).toBe('image/png')
    expect([...(icon?.data ?? [])]).toEqual([...png])
  })

  it('rejects non-images, errors, empty and oversized bodies', async () => {
    await expect(readIcon(respond('<html>', 'text/html'), 1024)).resolves.toBeNull()
    await expect(readIcon(respond(png, 'image/png', 404), 1024)).resolves.toBeNull()
    await expect(readIcon(respond(new Uint8Array(), 'image/png'), 1024)).resolves.toBeNull()
    await expect(readIcon(respond(new Uint8Array(2048), 'image/png'), 1024)).resolves.toBeNull()
  })

  it('stops reading an undeclared-length body as soon as it exceeds the cap', async () => {
    const { stream, state } = endless(new Uint8Array(512))
    await expect(readIcon(respond(stream, 'image/png'), 1024)).resolves.toBeNull()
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
    const loader = createFaviconLoader({ log, store: newStore() })
    const candidates = ['https://a.example/missing.txt', 'https://a.example/icon.png']

    const first = await loader.load(candidates, request(fetchIcon))
    expect(first).toMatch(/^data:image\/png;base64,/)
    await loader.load(candidates, request(fetchIcon))
    expect(fetchIcon).toHaveBeenCalledTimes(2)
  })

  it('sends no cookies or referrer', async () => {
    const fetchIcon = vi.fn<FaviconFetch>(() => Promise.resolve(respond(png, 'image/png')))
    await createFaviconLoader({ log, store: newStore() }).load(
      ['https://a.example/i.png'],
      request(fetchIcon),
    )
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
    const loader = createFaviconLoader({ log, store: newStore() })
    await expect(loader.load(['https://a.example/i.png'], request(fetchIcon))).resolves.toBeNull()
    await expect(loader.load(['https://a.example/i.png'], request(fetchIcon))).resolves.toMatch(
      /^data:image\/png/,
    )
  })

  it('only fetches private-network icons for pages on private hosts', async () => {
    const fetchIcon = vi.fn<FaviconFetch>(() => Promise.resolve(respond(png, 'image/png')))
    const loader = createFaviconLoader({ log, store: newStore() })
    const icons = ['http://192.168.1.1/admin/favicon.ico']
    await expect(loader.load(icons, request(fetchIcon))).resolves.toBeNull()
    expect(fetchIcon).not.toHaveBeenCalled()
    await expect(loader.load(icons, request(fetchIcon, 'http://192.168.1.1/'))).resolves.toMatch(
      /^data:image\/png/,
    )
  })

  it('ignores non-web schemes and accepts inline image data URLs', async () => {
    const fetchIcon = vi.fn<FaviconFetch>()
    const loader = createFaviconLoader({ log, store: newStore() })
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
    const loader = createFaviconLoader({ log, store: newStore() })
    await expect(
      loader.load(
        ['https://a.example/1.png', 'https://a.example/2.png'],
        request(fetchIcon, PAGE, abort.signal),
      ),
    ).resolves.toBeNull()
    expect(fetchIcon).toHaveBeenCalledTimes(1)
  })

  it('keeps icons across restarts and links them to the page', async () => {
    const store = newStore()
    const fetchIcon = vi.fn<FaviconFetch>(() => Promise.resolve(respond(png, 'image/png')))
    await createFaviconLoader({ log, store }).load(['https://a.example/i.png'], request(fetchIcon))
    // A new loader (the next launch) reuses the stored bytes without fetching.
    const icon = await createFaviconLoader({ log, store }).load(
      ['https://a.example/i.png'],
      request(fetchIcon),
    )
    expect(icon).toMatch(/^data:image\/png;base64,/)
    expect(fetchIcon).toHaveBeenCalledTimes(1)
    expect((await store.iconForPage(`${PAGE}#section`))?.mimeType).toBe('image/png')
  })

  it('refetches stale icons, and uses the stale copy if the refetch fails', async () => {
    let time = 0
    const store = newStore(() => time)
    const loader = createFaviconLoader({ log, store, maxAgeMs: 1000, now: () => time })
    const ok = vi.fn<FaviconFetch>(() => Promise.resolve(respond(png, 'image/png')))
    await loader.load(['https://a.example/i.png'], request(ok))
    time = 500
    await loader.load(['https://a.example/i.png'], request(ok))
    expect(ok).toHaveBeenCalledTimes(1)
    time = 5000
    const offline = vi.fn<FaviconFetch>(() => Promise.reject(new Error('offline')))
    await expect(loader.load(['https://a.example/i.png'], request(offline))).resolves.toMatch(
      /^data:image\/png/,
    )
    expect(offline).toHaveBeenCalledTimes(1)
  })

  it('without a store (a private session), keeps nothing and forgets with the loader', async () => {
    const fetchIcon = vi.fn<FaviconFetch>(() => Promise.resolve(respond(png, 'image/png')))
    const loader = createFaviconLoader({ log, store: null })
    await expect(loader.load(['https://a.example/i.png'], request(fetchIcon))).resolves.toMatch(
      /^data:image\/png;base64,/,
    )
    await expect(
      loader.load(['data:image/png;base64,iVBORw0KGgo='], request(fetchIcon)),
    ).resolves.toMatch(/^data:image\/png/)
    // Nothing to read back: the page's icon is not remembered anywhere.
    expect(await loader.storedIcon(PAGE)).toBeNull()
    // Fetched again (no stored copy to reuse, so no link to anything stored before).
    await loader.load(['https://a.example/i.png'], request(fetchIcon))
    expect(fetchIcon).toHaveBeenCalledTimes(2)

    // "No icon" answers stay with the loader: the next private session's loader asks again.
    const missing = vi.fn<FaviconFetch>(() => Promise.resolve(new Response('', { status: 404 })))
    await loader.load(['https://b.example/none.png'], request(missing))
    await loader.load(['https://b.example/none.png'], request(missing))
    expect(missing).toHaveBeenCalledTimes(1)
    await createFaviconLoader({ log, store: null }).load(
      ['https://b.example/none.png'],
      request(missing),
    )
    expect(missing).toHaveBeenCalledTimes(2)
  })

  it('stores inline icons by hash', async () => {
    const store = newStore()
    const dataUrl = 'data:image/png;base64,iVBORw0KGgo='
    await createFaviconLoader({ log, store }).load([dataUrl], request(vi.fn<FaviconFetch>()))
    expect((await store.iconForPage(PAGE))?.mimeType).toBe('image/png')
    expect(await store.iconByUrl(dataUrl)).not.toBeNull()
  })

  it('does not link an icon to a page the tab has left', async () => {
    const store = newStore()
    const abort = new AbortController()
    const fetchIcon = vi.fn<FaviconFetch>(() => {
      abort.abort()
      return Promise.resolve(respond(png, 'image/png'))
    })
    await createFaviconLoader({ log, store }).load(
      ['https://a.example/i.png'],
      request(fetchIcon, PAGE, abort.signal),
    )
    expect(await store.iconForPage(PAGE)).toBeNull()
  })

  it('still shows icons when the store fails', async () => {
    const broken: FaviconStore = {
      iconByUrl: () => Promise.reject(new Error('database is not open')),
      iconForPage: () => Promise.reject(new Error('database is not open')),
      saveIcon: () => Promise.reject(new Error('database is not open')),
      linkPage: () => Promise.reject(new Error('database is not open')),
      prune: () => Promise.reject(new Error('database is not open')),
      forgetPages: () => Promise.reject(new Error('database is not open')),
      forgetAllPages: () => Promise.reject(new Error('database is not open')),
    }
    const fetchIcon = vi.fn<FaviconFetch>(() => Promise.resolve(respond(png, 'image/png')))
    await expect(
      createFaviconLoader({ log, store: broken }).load(
        ['https://a.example/i.png'],
        request(fetchIcon),
      ),
    ).resolves.toMatch(/^data:image\/png/)
  })

  it('shows every icon a page sets but only stores what fits the write budget', async () => {
    const db = openTestDatabase()
    const store = createFaviconStore(db)
    const testLog = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const loader = createFaviconLoader({
      log: testLog,
      store,
      writeBudget: { writes: 5, bytes: 1_000_000, windowMs: 60_000 },
      now: () => 0,
    })
    for (let n = 0; n < 50; n += 1) {
      const icon = `data:image/png;base64,${Buffer.from(`icon ${n}`).toString('base64')}`
      await expect(loader.load([icon], request(vi.fn<FaviconFetch>()))).resolves.toBe(icon)
    }
    expect(db.prepare('SELECT COUNT(*) AS n FROM favicon_images').get()).toEqual({ n: 1 })
    expect(testLog.warn).toHaveBeenCalledTimes(1)
  })

  it('does not rewrite an inline icon that is already stored', async () => {
    let time = 1
    const db = openTestDatabase()
    const store = createFaviconStore(db, () => time)
    const loader = createFaviconLoader({ log, store, now: () => time })
    const icon = 'data:image/png;base64,iVBORw0KGgo='
    await loader.load([icon], request(vi.fn<FaviconFetch>()))
    time = 2
    await loader.load([icon], request(vi.fn<FaviconFetch>()))
    expect(db.prepare('SELECT fetched_at FROM favicon_images').all()).toEqual([{ fetched_at: 1 }])
  })

  it('survives a store that throws synchronously (a closed database)', async () => {
    const db = openTestDatabase()
    const store = createFaviconStore(db)
    db.close()
    const fetchIcon = vi.fn<FaviconFetch>(() => Promise.resolve(respond(png, 'image/png')))
    await expect(
      createFaviconLoader({ log, store }).load(['https://a.example/i.png'], request(fetchIcon)),
    ).resolves.toMatch(/^data:image\/png/)
  })
})
