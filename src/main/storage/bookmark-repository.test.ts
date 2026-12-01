import { describe, expect, it } from 'vitest'
import { createBookmarkRepository } from './bookmark-repository'
import { openTestDatabase } from './testing'

const setup = () => {
  let time = 0
  const db = openTestDatabase()
  const bookmarks = createBookmarkRepository(db, () => (time += 1))
  return { db, bookmarks }
}

describe('bookmark repository', () => {
  it('adds bookmarks at the end of the root folder and lists the newest first', async () => {
    const { db, bookmarks } = setup()
    const a = await bookmarks.add({ url: 'https://a.example/', title: 'A' })
    const b = await bookmarks.add({ url: 'https://b.example/', title: 'B' })
    expect(a).toMatchObject({ url: 'https://a.example/', title: 'A', createdAt: 1, updatedAt: 1 })
    expect((await bookmarks.list()).map((bookmark) => bookmark.id)).toEqual([b.id, a.id])
    expect(db.prepare('SELECT parent_id, position FROM bookmarks ORDER BY id').all()).toEqual([
      { parent_id: null, position: 0 },
      { parent_id: null, position: 1 },
    ])
  })

  it('searches URLs and titles case-insensitively, newest first, bounded', async () => {
    const { db, bookmarks } = setup()
    await bookmarks.add({ url: 'https://docs.example/Rust', title: 'Docs' })
    await bookmarks.add({ url: 'https://b.example/', title: 'The RUST book' })
    await bookmarks.add({ url: 'https://c.example/', title: 'Other' })
    db.prepare(
      "INSERT INTO bookmarks (url, title, position, created_at, updated_at) VALUES (NULL, 'rust folder', 9, 9, 9)",
    ).run()
    const found = await bookmarks.search('rust', 10)
    expect(found.map((bookmark) => bookmark.title)).toEqual(['The RUST book', 'Docs'])
    expect(await bookmarks.search('rust', 1)).toHaveLength(1)
    expect(await bookmarks.search('nothing', 10)).toEqual([])
  })

  it('searches the newest bookmarks through the created_at index', () => {
    const { db } = setup()
    const plan = (
      db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT id FROM bookmarks WHERE url IS NOT NULL
           ORDER BY created_at DESC, id DESC LIMIT 5000`,
        )
        .all() as { detail: string }[]
    )
      .map((row) => row.detail)
      .join('\n')
    expect(plan).toContain('bookmarks_created_at')
  })

  it('finds bookmarks by exact URL, oldest first', async () => {
    const { bookmarks } = setup()
    const first = await bookmarks.add({ url: 'https://a.example/', title: 'First' })
    await bookmarks.add({ url: 'https://a.example/', title: 'Duplicate' })
    expect(await bookmarks.findByUrl('https://a.example/')).toEqual(first)
    expect(await bookmarks.findByUrl('https://a.example/#x')).toBeNull()
    expect(await bookmarks.urls()).toEqual(['https://a.example/', 'https://a.example/'])
  })

  it('updates the title and URL, and reports unknown ids', async () => {
    const { bookmarks } = setup()
    const added = await bookmarks.add({ url: 'https://a.example/', title: 'A' })
    expect(await bookmarks.update(added.id, { title: 'Renamed' })).toMatchObject({
      url: 'https://a.example/',
      title: 'Renamed',
      createdAt: 1,
      updatedAt: 2,
    })
    expect(await bookmarks.update(added.id, { url: 'https://b.example/' })).toMatchObject({
      url: 'https://b.example/',
      title: 'Renamed',
    })
    expect(await bookmarks.update(999, { title: 'x' })).toBeNull()
  })

  it('removes bookmarks', async () => {
    const { bookmarks } = setup()
    const added = await bookmarks.add({ url: 'https://a.example/', title: 'A' })
    expect(await bookmarks.remove(added.id)).toBe(true)
    expect(await bookmarks.remove(added.id)).toBe(false)
    expect(await bookmarks.list()).toEqual([])
  })

  it('leaves folders alone: they are not listed, edited or removed as bookmarks', async () => {
    const { db, bookmarks } = setup()
    db.prepare(
      "INSERT INTO bookmarks (id, parent_id, url, title, position, created_at, updated_at) VALUES (50, NULL, NULL, 'Folder', 0, 1, 1)",
    ).run()
    db.prepare(
      "INSERT INTO bookmarks (id, parent_id, url, title, position, created_at, updated_at) VALUES (51, 50, 'https://in.example/', 'In folder', 0, 1, 1)",
    ).run()
    expect((await bookmarks.list()).map((bookmark) => bookmark.id)).toEqual([51])
    expect(await bookmarks.update(50, { title: 'x' })).toBeNull()
    expect(await bookmarks.remove(50)).toBe(false)
    // A new root bookmark goes after the folder.
    await bookmarks.add({ url: 'https://a.example/', title: 'A' })
    expect(
      db.prepare("SELECT position FROM bookmarks WHERE url = 'https://a.example/'").get(),
    ).toEqual({ position: 1 })
    // Deleting a folder deletes what it contains.
    db.prepare('DELETE FROM bookmarks WHERE id = 50').run()
    expect(await bookmarks.get(51)).toBeNull()
  })
})
