import { describe, expect, it } from 'vitest'
import { createFaviconStore, iconKey, pageKey } from './favicon-store'
import { openTestDatabase } from './testing'

const png = { mimeType: 'image/png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) }

describe('favicon store keys', () => {
  it('keys pages by http(s) URL without credentials or fragment', () => {
    expect(pageKey('https://user:pw@a.example/x?q=1#frag')).toBe('https://a.example/x?q=1')
    expect(pageKey('dainamo://settings/')).toBeNull()
    expect(pageKey('about:blank')).toBeNull()
    expect(pageKey('nonsense')).toBeNull()
  })

  it('keys inline icons by hash', () => {
    expect(iconKey('https://a.example/i.png')).toBe('https://a.example/i.png')
    expect(iconKey('data:image/png;base64,AAAA')).toMatch(/^data:sha256,[0-9a-f]{64}$/)
  })
})

describe('favicon store', () => {
  it('stores icons and links pages to them', async () => {
    let time = 10
    const store = createFaviconStore(openTestDatabase(), () => time)
    await store.saveIcon('https://a.example/i.png', png)
    await store.linkPage('https://a.example/page#top', 'https://a.example/i.png')
    const icon = await store.iconForPage('https://a.example/page')
    expect(icon?.mimeType).toBe('image/png')
    expect([...(icon?.data ?? [])]).toEqual([...png.data])
    expect(icon?.fetchedAt).toBe(10)

    time = 20
    await store.saveIcon('https://a.example/i.png', { ...png, mimeType: 'image/webp' })
    expect(await store.iconByUrl('https://a.example/i.png')).toMatchObject({
      mimeType: 'image/webp',
      fetchedAt: 20,
    })
  })

  it('ignores links to unknown icons and non-web pages', async () => {
    const db = openTestDatabase()
    const store = createFaviconStore(db)
    await store.linkPage('https://a.example/', 'https://a.example/missing.png')
    await store.saveIcon('https://a.example/i.png', png)
    await store.linkPage('dainamo://history/', 'https://a.example/i.png')
    expect(db.prepare('SELECT * FROM favicon_pages').all()).toEqual([])
  })

  it('refuses non-image types, and never serves a tampered row', async () => {
    const db = openTestDatabase()
    const store = createFaviconStore(db)
    await expect(
      store.saveIcon('https://a.example/x', { mimeType: 'text/html', data: png.data }),
    ).rejects.toThrow()
    db.prepare(
      "INSERT INTO favicon_images (icon_url, mime_type, data, fetched_at) VALUES ('https://a.example/evil', 'text/html', x'00', 1)",
    ).run()
    await expect(store.iconByUrl('https://a.example/evil')).resolves.toBeNull()
  })

  it('prunes the oldest pages and icons no page uses', async () => {
    let time = 0
    const db = openTestDatabase()
    const store = createFaviconStore(db, () => time)
    for (const n of [1, 2, 3]) {
      time = n
      await store.saveIcon(`https://${n}.example/i.png`, png)
      await store.linkPage(`https://${n}.example/`, `https://${n}.example/i.png`)
    }
    await expect(store.prune({ maxPages: 2, maxBytes: 1e9 })).resolves.toEqual({
      pages: 1,
      icons: 1,
    })
    expect(await store.iconForPage('https://1.example/')).toBeNull()
    expect(await store.iconByUrl('https://1.example/i.png')).toBeNull()
    expect(await store.iconForPage('https://3.example/')).not.toBeNull()
  })

  it('drops the least recently used icons beyond the byte budget', async () => {
    let time = 0
    const store = createFaviconStore(openTestDatabase(), () => time)
    for (const n of [1, 2, 3, 4]) {
      time = n
      await store.saveIcon(`https://${n}.example/i.png`, {
        mimeType: 'image/png',
        data: new Uint8Array(1000),
      })
      await store.linkPage(`https://${n}.example/`, `https://${n}.example/i.png`)
    }
    // Page 1 is visited again, so its icon is now the most recently used.
    time = 5
    await store.linkPage('https://1.example/', 'https://1.example/i.png')
    // (Pages removed by the cascade aren't counted.)
    await expect(store.prune({ maxPages: 100, maxBytes: 2500 })).resolves.toMatchObject({
      icons: 2,
    })
    expect(await store.iconForPage('https://1.example/')).not.toBeNull()
    expect(await store.iconForPage('https://4.example/')).not.toBeNull()
    expect(await store.iconForPage('https://2.example/')).toBeNull()
    expect(await store.iconForPage('https://3.example/')).toBeNull()
  })

  it("deletes a page's previous icon when nothing else uses it", async () => {
    const db = openTestDatabase()
    const store = createFaviconStore(db)
    await store.saveIcon('https://a.example/old.png', png)
    await store.saveIcon('https://a.example/new.png', png)
    await store.saveIcon('https://a.example/shared.png', png)
    await store.linkPage('https://a.example/', 'https://a.example/old.png')
    await store.linkPage('https://a.example/', 'https://a.example/new.png')
    expect(await store.iconByUrl('https://a.example/old.png')).toBeNull()

    await store.linkPage('https://a.example/x', 'https://a.example/shared.png')
    await store.linkPage('https://a.example/y', 'https://a.example/shared.png')
    await store.linkPage('https://a.example/x', 'https://a.example/new.png')
    expect(await store.iconByUrl('https://a.example/shared.png')).not.toBeNull()
  })

  it('forgets pages that left history, keeping the ones asked for, and their unused icons', async () => {
    const db = openTestDatabase()
    const store = createFaviconStore(db)
    await store.saveIcon('https://a.example/a.png', png)
    await store.saveIcon('https://b.example/b.png', png)
    await store.saveIcon('https://shared.example/s.png', png)
    await store.linkPage('https://a.example/', 'https://a.example/a.png')
    await store.linkPage('https://b.example/', 'https://b.example/b.png')
    await store.linkPage('https://shared.example/1', 'https://shared.example/s.png')
    await store.linkPage('https://shared.example/2', 'https://shared.example/s.png')

    await expect(
      store.forgetPages(
        [
          'https://user:pw@a.example/#frag',
          'https://b.example/',
          'https://shared.example/1',
          'dainamo://history/',
        ],
        new Set(['https://b.example/']),
      ),
    ).resolves.toBe(2)
    expect(await store.iconForPage('https://a.example/')).toBeNull()
    expect(await store.iconByUrl('https://a.example/a.png')).toBeNull()
    // Kept (e.g. bookmarked), and an icon another page still uses survives.
    expect(await store.iconForPage('https://b.example/')).not.toBeNull()
    expect(await store.iconForPage('https://shared.example/2')).not.toBeNull()
  })

  it('forgets every page but the kept ones', async () => {
    const db = openTestDatabase()
    const store = createFaviconStore(db)
    for (const n of [1, 2, 3]) {
      await store.saveIcon(`https://${n}.example/i.png`, png)
      await store.linkPage(`https://${n}.example/`, `https://${n}.example/i.png`)
    }
    await expect(store.forgetAllPages(new Set(['https://2.example/']))).resolves.toBe(2)
    expect(db.prepare('SELECT page_url FROM favicon_pages').all()).toEqual([
      { page_url: 'https://2.example/' },
    ])
    expect(db.prepare('SELECT icon_url FROM favicon_images').all()).toEqual([
      { icon_url: 'https://2.example/i.png' },
    ])
    await expect(store.forgetAllPages()).resolves.toBe(1)
    expect(db.prepare('SELECT COUNT(*) AS n FROM favicon_images').get()).toEqual({ n: 0 })
  })

  it('finds no icon once the profile has closed at quit', async () => {
    const db = openTestDatabase()
    const store = createFaviconStore(db)
    const image = { mimeType: 'image/png', data: new Uint8Array([1, 2, 3]) }
    await store.saveIcon('https://example.com/favicon.ico', image)
    await store.linkPage('https://example.com/', 'https://example.com/favicon.ico')
    db.close()
    await expect(store.iconForPage('https://example.com/')).resolves.toBeNull()
    await expect(store.iconByUrl('https://example.com/favicon.ico')).resolves.toBeNull()
  })
})
