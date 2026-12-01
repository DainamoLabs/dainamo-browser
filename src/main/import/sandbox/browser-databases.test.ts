import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  chromeVisits,
  firefoxBookmarks,
  firefoxVisits,
  safariVisits,
  UnexpectedSchemaError,
} from './browser-databases'
import { writeChromeHistory, writeFirefoxPlaces, writeSafariHistory } from './fixtures-testing'
import type { SqlDatabase } from './sqlite'
import { openDiskDatabase } from './sqlite-testing'

let dir: string
const open: SqlDatabase[] = []
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dainamo-databases-'))
})
afterEach(async () => {
  for (const db of open.splice(0)) db.close()
  await rm(dir, { recursive: true, force: true })
})

/** The database at `path`, opened as the import sandbox opens it (D-088). */
const read = async (path: string) => {
  const db = await openDiskDatabase(path)
  open.push(db)
  return db
}

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 1, 12)
const range = { since: NOW - 90 * DAY, until: NOW, limit: 100 }

const visits = [
  { url: 'https://new.example/', title: 'New', at: NOW - 1000, typed: true },
  { url: 'https://frame.example/', title: 'Frame', at: NOW - 2000, subframe: true },
  { url: 'https://new.example/', title: 'New', at: NOW - DAY },
  { url: 'https://old.example/', title: 'Old', at: NOW - 100 * DAY },
  { url: 'https://future.example/', title: 'Future', at: NOW + DAY },
]

describe('history from other browsers (D-073)', () => {
  it('reads Chrome visits newest first, in range, without frames, with typed visits', async () => {
    const path = join(dir, 'History')
    writeChromeHistory(path, visits)
    expect([...chromeVisits(await read(path), range)]).toEqual([
      { url: 'https://new.example/', title: 'New', visitedAt: NOW - 1000, typed: true },
      { url: 'https://new.example/', title: 'New', visitedAt: NOW - DAY, typed: false },
    ])
    expect([...chromeVisits(await read(path), { ...range, limit: 1 })]).toHaveLength(1)
  })

  it('reads Firefox visits the same way', async () => {
    const path = join(dir, 'places.sqlite')
    writeFirefoxPlaces(path, { visits })
    expect([...firefoxVisits(await read(path), range)]).toEqual([
      { url: 'https://new.example/', title: 'New', visitedAt: NOW - 1000, typed: true },
      { url: 'https://new.example/', title: 'New', visitedAt: NOW - DAY, typed: false },
    ])
  })

  it('reads Safari visits (failed loads left out)', async () => {
    const path = join(dir, 'History.db')
    writeSafariHistory(path, visits)
    expect([...safariVisits(await read(path), range)]).toEqual([
      { url: 'https://new.example/', title: 'New', visitedAt: NOW - 1000, typed: false },
      { url: 'https://new.example/', title: 'New', visitedAt: NOW - DAY, typed: false },
    ])
  })

  it('refuses a database of another browser', async () => {
    const path = join(dir, 'History')
    writeChromeHistory(path, [])
    const db = await read(path)
    expect(() => [...firefoxVisits(db, range)]).toThrow(UnexpectedSchemaError)
    expect(() => [...safariVisits(db, range)]).toThrow(UnexpectedSchemaError)
    expect(() => firefoxBookmarks(db, { maxItems: 10, maxDepth: 5 })).toThrow(UnexpectedSchemaError)
  })
})

describe('Firefox bookmarks (D-072)', () => {
  it('turns the roots into folders and leaves out separators and place: queries', async () => {
    const path = join(dir, 'places.sqlite')
    writeFirefoxPlaces(path, {
      toolbar: [
        { title: 'Most Visited', url: 'place:sort=8&maxResults=10' },
        { title: 'A', url: 'https://a.example/' },
        { title: '', separator: true },
        {
          title: 'Work',
          children: [
            { title: 'B', url: 'https://b.example/#x' },
            { title: 'Script', url: 'javascript:void(0)' },
          ],
        },
      ],
      menu: [{ title: 'C', url: 'http://c.example/' }],
    })
    const parsed = firefoxBookmarks(await read(path), { maxItems: 100, maxDepth: 18 })
    expect(parsed.tree).toEqual([
      {
        kind: 'folder',
        title: 'Bookmarks Toolbar',
        children: [
          { kind: 'url', title: 'A', url: 'https://a.example/' },
          {
            kind: 'folder',
            title: 'Work',
            children: [{ kind: 'url', title: 'B', url: 'https://b.example/#x' }],
          },
        ],
      },
      {
        kind: 'folder',
        title: 'Bookmarks Menu',
        children: [{ kind: 'url', title: 'C', url: 'http://c.example/' }],
      },
    ])
    // The place: query is not counted; the javascript: bookmark is.
    expect(parsed).toMatchObject({ bookmarks: 3, folders: 3, skipped: 1, truncated: false })
  })

  it('walks a damaged tree whose folder contains itself only once', async () => {
    const path = join(dir, 'places.sqlite')
    writeFirefoxPlaces(path, { toolbar: [{ title: 'Loop', children: [] }] })
    const db = new DatabaseSync(path)
    db.exec(
      "UPDATE moz_bookmarks SET parent = id WHERE title = 'Loop'; INSERT INTO moz_bookmarks (type, parent, position, title) SELECT 2, id, 0, 'Inner' FROM moz_bookmarks WHERE title = 'Loop'",
    )
    db.close()
    const parsed = firefoxBookmarks(await read(path), { maxItems: 100, maxDepth: 18 })
    // Loop left the toolbar (its parent is itself), so the toolbar is empty.
    expect(parsed.tree).toEqual([])
  })

  it('keeps within the item limit', async () => {
    const path = join(dir, 'places.sqlite')
    writeFirefoxPlaces(path, {
      toolbar: Array.from({ length: 50 }, (_, index) => ({
        title: String(index),
        url: `https://e${String(index)}.example/`,
      })),
    })
    const parsed = firefoxBookmarks(await read(path), { maxItems: 10, maxDepth: 18 })
    expect(parsed.bookmarks + parsed.folders).toBe(10)
    expect(parsed.truncated).toBe(true)
  })
})
