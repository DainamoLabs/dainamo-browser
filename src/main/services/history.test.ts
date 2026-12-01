import { describe, expect, it } from 'vitest'
import { createBookmarkRepository } from '../storage/bookmark-repository'
import { createFaviconStore } from '../storage/favicon-store'
import { createHistoryRepository } from '../storage/history-repository'
import { openTestDatabase, testLogger } from '../storage/testing'
import { createBookmarkService } from './bookmarks'
import { HISTORY_RETENTION_MS, MAX_HISTORY_URL_LENGTH } from '@shared/history'
import { createHistoryService } from './history'

const HOUR = 60 * 60 * 1000
const png = { mimeType: 'image/png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) }

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

async function setup() {
  let time = 1_000 * HOUR
  const db = openTestDatabase()
  const log = testLogger()
  const favicons = createFaviconStore(db)
  const bookmarks = await createBookmarkService(createBookmarkRepository(db), log)
  const history = createHistoryService({
    repository: createHistoryRepository(db),
    favicons,
    savedUrls: () => bookmarks.urls(),
    log,
    now: () => time,
  })
  const visit = async (url: string, at: number, title = '') => {
    time = at
    await history.recordVisit(url, title)
    await favicons.saveIcon(`${new URL(url).origin}/icon.png`, png)
    await favicons.linkPage(url, `${new URL(url).origin}/icon.png`)
  }
  return {
    db,
    log,
    favicons,
    bookmarks,
    history,
    visit,
    setNow: (at: number) => (time = at),
  }
}

const iconPages = (db: ReturnType<typeof openTestDatabase>) =>
  (
    db.prepare('SELECT page_url FROM favicon_pages ORDER BY page_url').all() as {
      page_url: string
    }[]
  ).map((row) => row.page_url)

describe('history service', () => {
  it('records only web pages, without credentials or fragments', async () => {
    const { history } = await setup()
    await history.recordVisit('https://user:secret@a.example/path?q=1#section', 'A')
    await history.recordVisit('dainamo://history/', 'History')
    await history.recordVisit('about:blank', '')
    await history.recordVisit('data:text/html,hi', '')
    history.recordTitle('https://user:secret@a.example/path?q=1#other', 'Renamed')
    const entries = await history.query({ limit: 10 })
    expect(entries.map((e) => [e.url, e.title])).toEqual([
      ['https://a.example/path?q=1', 'Renamed'],
    ])
    expect(JSON.stringify(entries)).not.toContain('secret')
  })

  it('logs recording failures instead of throwing into the tab', async () => {
    const { db, history, log } = await setup()
    db.close()
    await expect(history.recordVisit('https://a.example/', 'A')).resolves.toBeNull()
    await settle()
    expect(log.error).toHaveBeenCalledWith('failed to record a visit', expect.anything())
  })

  it('deleting an entry forgets the favicons of pages that left history', async () => {
    const { db, history, visit } = await setup()
    await visit('https://a.example/', 1 * HOUR)
    await visit('https://b.example/', 2 * HOUR)
    await visit('https://a.example/', 3 * HOUR)
    await visit('https://a.example/', 4 * HOUR)
    const [newestOfA, , , oldestOfA] = await history.query({ limit: 10 })
    if (newestOfA === undefined || oldestOfA === undefined) throw new Error('missing visits')

    // The newest row is the two back-to-back visits at 3 and 4 o'clock.
    await history.deleteEntry({ visitId: newestOfA.id, notBefore: 0 })
    expect((await history.query({ limit: 10 })).map((e) => e.visitedAt)).toEqual([
      2 * HOUR,
      1 * HOUR,
    ])
    expect(iconPages(db)).toEqual(['https://a.example/', 'https://b.example/'])
    await history.deleteEntry({ visitId: oldestOfA.id, notBefore: 0 })
    expect(iconPages(db)).toEqual(['https://b.example/'])
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM favicon_images WHERE icon_url LIKE 'https://a.example/%'",
        )
        .get(),
    ).toEqual({ n: 0 })
  })

  it('never records URLs longer than the limit', async () => {
    const { history } = await setup()
    const long = `https://a.example/?q=${'x'.repeat(MAX_HISTORY_URL_LENGTH)}`
    await expect(history.recordVisit(long, 'Long')).resolves.toBeNull()
    history.recordTitle(long, 'Long')
    const atLimit = `https://a.example/?q=${'x'.repeat(MAX_HISTORY_URL_LENGTH - 21)}`
    expect(atLimit).toHaveLength(MAX_HISTORY_URL_LENGTH)
    await expect(history.recordVisit(atLimit, '')).resolves.not.toBeNull()
    expect((await history.query({ limit: 10 })).map((e) => e.url)).toEqual([atLimit])
  })

  it('replaces a visit, forgetting the icon of a page that left history', async () => {
    const { db, history, visit, setNow } = await setup()
    await visit('https://a.example/', 1 * HOUR)
    const [first] = await history.query({ limit: 1 })
    if (first === undefined) throw new Error('missing visit')
    setNow(2 * HOUR)
    await expect(history.replaceVisit(first.id, 'https://a.example/2', 'Two')).resolves.toBe(
      first.id,
    )
    expect(
      (await history.query({ limit: 10 })).map((e) => [e.id, e.url, e.title, e.visitedAt]),
    ).toEqual([[first.id, 'https://a.example/2', 'Two', 2 * HOUR]])
    expect(iconPages(db)).toEqual([])

    // A visit deleted meanwhile (history cleared) is recorded anew.
    await history.clear('all')
    const again = await history.replaceVisit(first.id, 'https://a.example/3', '')
    expect(again).not.toBeNull()
    expect(again).not.toBe(first.id)
    expect((await history.query({ limit: 10 })).map((e) => e.url)).toEqual(['https://a.example/3'])
  })

  it('expires visits older than the retention period with their icons', async () => {
    const { db, history, visit, bookmarks, setNow } = await setup()
    const DAY = 24 * HOUR
    await visit('https://old.example/', 1 * DAY)
    await visit('https://marked.example/', 1 * DAY)
    await visit('https://both.example/', 2 * DAY)
    await visit('https://both.example/', 95 * DAY)
    await bookmarks.bookmarkPage('https://marked.example/', 'Marked')
    setNow(2 * DAY + HISTORY_RETENTION_MS + 1)

    await expect(history.expire()).resolves.toBe(2)
    expect((await history.query({ limit: 10 })).map((e) => e.url)).toEqual([
      'https://both.example/',
    ])
    expect(iconPages(db)).toEqual(['https://both.example/', 'https://marked.example/'])
  })

  it('forgets an unbookmarked page’s icon only if the page is not in history', async () => {
    const { db, history, visit, favicons, bookmarks } = await setup()
    await visit('https://visited.example/', 1 * HOUR)
    await favicons.linkPage('https://gone.example/a', 'https://visited.example/icon.png')
    await favicons.linkPage('https://kept.example/a', 'https://visited.example/icon.png')
    await bookmarks.bookmarkPage('https://kept.example/a#other-anchor', 'Kept')

    await history.forgetIconsIfUnused([
      'https://visited.example/#x',
      'https://gone.example/a#x',
      'https://kept.example/a',
    ])
    await history.forgetIconsIfUnused([])
    expect(iconPages(db)).toEqual(['https://kept.example/a', 'https://visited.example/'])
  })

  it('clears a time range, keeping older pages and bookmarked pages’ icons', async () => {
    const { db, history, visit, bookmarks, setNow } = await setup()
    await visit('https://old.example/', 10 * HOUR)
    await visit('https://recent.example/', 99.5 * HOUR)
    await visit('https://marked.example/doc', 99.6 * HOUR)
    await bookmarks.bookmarkPage('https://marked.example/doc#top', 'Doc')
    setNow(100 * HOUR)

    await history.clear('last-hour')
    expect((await history.query({ limit: 10 })).map((e) => e.url)).toEqual(['https://old.example/'])
    expect(iconPages(db)).toEqual(['https://marked.example/doc', 'https://old.example/'])
  })

  it('clears all time, including favicon links of pages not in history', async () => {
    const { db, history, visit, favicons, bookmarks, setNow } = await setup()
    await visit('https://a.example/', 1 * HOUR)
    await visit('https://marked.example/', 2 * HOUR)
    await favicons.linkPage('https://untracked.example/', 'https://a.example/icon.png')
    await bookmarks.bookmarkPage('https://marked.example/', 'Marked')
    setNow(10_000 * HOUR)

    await history.clear('all')
    expect(await history.query({ limit: 10 })).toEqual([])
    expect(iconPages(db)).toEqual(['https://marked.example/'])
  })
  it('deletes a suggested page with its visits and icon, announcing it (D-029)', async () => {
    const { db, history, visit } = await setup()
    const removals: unknown[] = []
    history.onRemoved((removed) => removals.push(removed))
    await visit('https://a.example/x', 1 * HOUR)
    await visit('https://a.example/x', 2 * HOUR)
    await visit('https://b.example/', 3 * HOUR)
    // The URL is normalised like recorded ones (credentials and fragment ignored).
    await expect(history.deleteUrl('https://user@a.example/x#top')).resolves.toBe(true)
    await expect(history.deleteUrl('https://a.example/x')).resolves.toBe(false)
    await expect(history.deleteUrl('dainamo://history/')).resolves.toBe(false)
    expect(iconPages(db)).toEqual(['https://b.example/'])
    expect(removals).toEqual([{ all: false, urls: new Set(['https://a.example/x']) }])
    const left = await history.query({ limit: 10 })
    expect(left.map((entry) => entry.url)).toEqual(['https://b.example/'])
  })

  it('records typed visits and serves suggestion candidates', async () => {
    const { history } = await setup()
    await history.recordVisit('https://github.com/a', 'A', true)
    await history.recordVisit('https://github.com/a', 'A')
    await expect(
      history.suggestionCandidates({ prefixes: ['git'], term: 'git', limit: 5 }),
    ).resolves.toEqual([
      expect.objectContaining({ url: 'https://github.com/a', visitCount: 2, typedCount: 1 }),
    ])
  })

  it('announces deleted pages to back/forward lists, but not empty deletions', async () => {
    const { history, visit, setNow } = await setup()
    const removals: unknown[] = []
    const stop = history.onRemoved((removed) => removals.push(removed))
    await visit('https://old.example/', 10 * HOUR)
    await visit('https://both.example/', 10 * HOUR)
    await visit('https://both.example/', 99.5 * HOUR)
    await visit('https://recent.example/', 99.5 * HOUR)
    setNow(100 * HOUR)

    await history.clear('last-hour')
    // both.example was also visited before the range: it stays in history and in tabs.
    expect(removals).toEqual([{ all: false, urls: new Set(['https://recent.example/']) }])
    await history.clear('last-hour')
    expect(removals).toHaveLength(1)
    await history.clear('all')
    expect(removals.at(-1)).toEqual({ all: true })
    stop()
    await history.clear('all')
    expect(removals).toHaveLength(2)
  })
})

describe('history import (D-073)', () => {
  it('adds visits at their own times, skips repeats and feeds the address bar', async () => {
    const { history, setNow } = await setup()
    // A visit Dainamo already has.
    setNow(1_500 * HOUR)
    await history.recordVisit('https://github.com/a', 'Old title')
    setNow(2_000 * HOUR)
    const visits = [
      { url: 'https://github.com/a', title: 'New title', visitedAt: 1_600 * HOUR, typed: true },
      { url: 'https://github.com/a', title: 'Older', visitedAt: 1_400 * HOUR, typed: false },
      { url: 'https://github.com/a', title: 'Dup', visitedAt: 1_500 * HOUR, typed: false },
      { url: 'https://b.example/', title: '', visitedAt: 1_700 * HOUR, typed: false },
      // Not normalised, not a web page, from the future, not a whole millisecond.
      { url: 'https://user:pw@c.example/', title: '', visitedAt: HOUR, typed: false },
      { url: 'file:///etc/hosts', title: '', visitedAt: HOUR, typed: false },
      { url: 'https://d.example/', title: '', visitedAt: 3_000 * HOUR, typed: false },
      { url: 'https://e.example/', title: '', visitedAt: 1.5, typed: false },
    ]
    await expect(history.importVisits(visits)).resolves.toEqual({
      added: 3,
      duplicates: 1,
      invalid: 4,
    })
    // Importing again adds nothing.
    await expect(history.importVisits(visits.slice(0, 4))).resolves.toEqual({
      added: 0,
      duplicates: 4,
      invalid: 0,
    })
    const entries = await history.query({ limit: 10 })
    expect(entries.map((entry) => [entry.url, entry.visitedAt, entry.title])).toEqual([
      ['https://b.example/', 1_700 * HOUR, ''],
      ['https://github.com/a', 1_600 * HOUR, 'New title'],
      ['https://github.com/a', 1_500 * HOUR, 'New title'],
      ['https://github.com/a', 1_400 * HOUR, 'New title'],
    ])
    await expect(
      history.suggestionCandidates({ prefixes: ['git'], term: null, limit: 5 }),
    ).resolves.toEqual([
      {
        url: 'https://github.com/a',
        title: 'New title',
        visitCount: 3,
        typedCount: 1,
        lastVisitAt: 1_600 * HOUR,
      },
    ])
  })

  it('keeps the newest title when older visits arrive later', async () => {
    const { history, setNow } = await setup()
    setNow(2_000 * HOUR)
    await history.importVisits([
      { url: 'https://a.example/', title: 'Newest', visitedAt: 1_900 * HOUR, typed: false },
    ])
    await history.importVisits([
      { url: 'https://a.example/', title: 'Older', visitedAt: 1_800 * HOUR, typed: false },
    ])
    const [candidate] = await history.suggestionCandidates({
      prefixes: ['a.example'],
      term: null,
      limit: 5,
    })
    expect(candidate).toMatchObject({ title: 'Newest', visitCount: 2, lastVisitAt: 1_900 * HOUR })
  })
})
