import { describe, expect, it } from 'vitest'
import { urlMatchKey } from '@shared/suggestions/match'
import {
  createHistoryRepository,
  escapeLike,
  MAX_HISTORY_TITLE_LENGTH,
  SUGGESTION_RECENT_WINDOW,
} from './history-repository'
import { openTestDatabase } from './testing'

const setup = () => {
  const db = openTestDatabase()
  return { db, history: createHistoryRepository(db) }
}

const urls = (entries: readonly { url: string }[]) => entries.map((entry) => entry.url)

describe('history repository', () => {
  it('records visits and keeps per-page aggregates', async () => {
    const { db, history } = setup()
    await history.recordVisit('https://a.example/', 'A', 10)
    await history.recordVisit('https://b.example/', 'B', 20)
    await history.recordVisit('https://a.example/', '', 30)

    const entries = await history.query({ limit: 10 })
    expect(entries.map((e) => [e.url, e.title, e.visitedAt])).toEqual([
      ['https://a.example/', 'A', 30],
      ['https://b.example/', 'B', 20],
      ['https://a.example/', 'A', 10],
    ])
    expect(
      db
        .prepare(
          "SELECT visit_count, last_visit_at FROM history_urls WHERE url = 'https://a.example/'",
        )
        .get(),
    ).toEqual({
      visit_count: 2,
      last_visit_at: 30,
    })
  })

  it('updates titles of known pages only, bounded in length', async () => {
    const { db, history } = setup()
    await history.recordVisit('https://a.example/', 'Old', 1)
    await history.setTitle('https://a.example/', 'x'.repeat(MAX_HISTORY_TITLE_LENGTH + 50))
    await history.setTitle('https://never.example/', 'Ghost')
    const [entry] = await history.query({ limit: 1 })
    expect(entry?.title).toHaveLength(MAX_HISTORY_TITLE_LENGTH)
    expect(db.prepare('SELECT COUNT(*) AS n FROM history_urls').get()).toEqual({ n: 1 })
  })

  it('pages newest first with a cursor, including visits sharing a timestamp', async () => {
    const { history } = setup()
    for (let n = 0; n < 5; n += 1) await history.recordVisit(`https://${n}.example/`, '', 100)
    await history.recordVisit('https://old.example/', '', 50)

    const first = await history.query({ limit: 3 })
    const last = first.at(-1)
    if (last === undefined) throw new Error('no entries')
    const second = await history.query({ limit: 3, after: last })
    expect([...urls(first), ...urls(second)]).toEqual([
      'https://4.example/',
      'https://3.example/',
      'https://2.example/',
      'https://1.example/',
      'https://0.example/',
      'https://old.example/',
    ])
  })

  it('searches URLs and titles case-insensitively', async () => {
    const { history } = setup()
    await history.recordVisit('https://docs.example/guide', 'The Guide', 1)
    await history.recordVisit('https://news.example/', 'Daily NEWS', 2)
    expect(urls(await history.query({ text: 'guide', limit: 10 }))).toEqual([
      'https://docs.example/guide',
    ])
    expect(urls(await history.query({ text: 'news', limit: 10 }))).toEqual([
      'https://news.example/',
    ])
    expect(await history.query({ text: 'absent', limit: 10 })).toEqual([])
  })

  it('treats LIKE wildcards and the escape character in search text literally', async () => {
    const { history } = setup()
    await history.recordVisit('https://a.example/100%25', '100% done', 1)
    await history.recordVisit('https://a.example/1000', '1000 done', 2)
    await history.recordVisit('https://a.example/snake', 'snake_case', 3)
    await history.recordVisit('https://a.example/snakes', 'snakeXcase', 4)
    await history.recordVisit('https://a.example/back', 'back\\slash', 5)
    await history.recordVisit('https://a.example/backs', 'backslash', 6)

    expect(urls(await history.query({ text: '100%', limit: 10 }))).toEqual([
      'https://a.example/100%25',
    ])
    expect(urls(await history.query({ text: 'snake_', limit: 10 }))).toEqual([
      'https://a.example/snake',
    ])
    expect(urls(await history.query({ text: 'k\\s', limit: 10 }))).toEqual([
      'https://a.example/back',
    ])
    expect(escapeLike('50%_off\\')).toBe('50\\%\\_off\\\\')
  })

  it('pages search results with a cursor', async () => {
    const { history } = setup()
    for (let n = 1; n <= 4; n += 1) await history.recordVisit(`https://match${n}.example/`, '', n)
    await history.recordVisit('https://other.example/', '', 5)
    const first = await history.query({ text: 'match', limit: 2 })
    const last = first.at(-1)
    if (last === undefined) throw new Error('no entries')
    expect(urls(await history.query({ text: 'match', limit: 2, after: last }))).toEqual([
      'https://match2.example/',
      'https://match1.example/',
    ])
  })

  it('deletes single visits, and pages once their last visit is gone', async () => {
    const { db, history } = setup()
    await history.recordVisit('https://a.example/', 'A', 10)
    await history.recordVisit('https://a.example/', 'A', 20)
    await history.recordVisit('https://b.example/', 'B', 30)
    const entries = await history.query({ limit: 10 })
    const visitId = (url: string, at: number) => {
      const entry = entries.find((e) => e.url === url && e.visitedAt === at)
      if (entry === undefined) throw new Error(`no visit to ${url} at ${at}`)
      return entry.id
    }

    await expect(history.deleteVisits([visitId('https://a.example/', 20)])).resolves.toEqual([])
    expect(
      db
        .prepare(
          "SELECT visit_count, last_visit_at FROM history_urls WHERE url = 'https://a.example/'",
        )
        .get(),
    ).toEqual({ visit_count: 1, last_visit_at: 10 })

    await expect(
      history.deleteVisits([
        visitId('https://a.example/', 10),
        visitId('https://b.example/', 30),
        999,
      ]),
    ).resolves.toEqual(['https://a.example/', 'https://b.example/'])
    expect(db.prepare('SELECT COUNT(*) AS n FROM history_urls').get()).toEqual({ n: 0 })
  })

  it('deletes a time range, including its boundary, keeping older visits', async () => {
    const { db, history } = setup()
    await history.recordVisit('https://old.example/', '', 100)
    await history.recordVisit('https://both.example/', '', 150)
    await history.recordVisit('https://both.example/', '', 200)
    await history.recordVisit('https://edge.example/', '', 200)
    await history.recordVisit('https://new.example/', '', 300)

    const removed = await history.deleteSince(200)
    expect(removed.sort()).toEqual(['https://edge.example/', 'https://new.example/'])
    expect(urls(await history.query({ limit: 10 }))).toEqual([
      'https://both.example/',
      'https://old.example/',
    ])
    expect(
      db
        .prepare(
          "SELECT visit_count, last_visit_at FROM history_urls WHERE url = 'https://both.example/'",
        )
        .get(),
    ).toEqual({ visit_count: 1, last_visit_at: 150 })
  })

  it('clears everything', async () => {
    const { db, history } = setup()
    await history.recordVisit('https://a.example/', 'A', 1)
    await history.clear()
    expect(db.prepare('SELECT COUNT(*) AS n FROM history_visits').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM history_urls').get()).toEqual({ n: 0 })
  })

  it('replaces a visit with a visit to another page, removing the old page if unvisited', async () => {
    const { db, history } = setup()
    const first = await history.recordVisit('https://a.example/1', 'One', 10)
    await expect(history.replaceVisit(first, 'https://a.example/2', 'Two', 20)).resolves.toEqual({
      removed: ['https://a.example/1'],
    })
    expect(
      (await history.query({ limit: 10 })).map((e) => [e.id, e.url, e.title, e.visitedAt]),
    ).toEqual([[first, 'https://a.example/2', 'Two', 20]])
    expect(db.prepare('SELECT url, visit_count, last_visit_at FROM history_urls').all()).toEqual([
      { url: 'https://a.example/2', visit_count: 1, last_visit_at: 20 },
    ])
    // A page with other visits stays; replacing with the same page keeps the count right.
    await history.recordVisit('https://a.example/2', '', 30)
    const latest = (await history.query({ limit: 1 }))[0]?.id ?? 0
    await expect(history.replaceVisit(latest, 'https://a.example/2', '', 40)).resolves.toEqual({
      removed: [],
    })
    expect(db.prepare('SELECT visit_count, last_visit_at FROM history_urls').get()).toEqual({
      visit_count: 2,
      last_visit_at: 40,
    })
    await expect(history.replaceVisit(999, 'https://a.example/3', '', 50)).resolves.toBeNull()
  })

  it('knows which pages are in history', async () => {
    const { history } = setup()
    await history.recordVisit('https://a.example/', '', 1)
    expect(await history.hasUrl('https://a.example/')).toBe(true)
    expect(await history.hasUrl('https://b.example/')).toBe(false)
  })

  it('deletes a run of back-to-back visits longer than any page of results', async () => {
    const { db, history } = setup()
    await history.recordVisit('https://other.example/', '', 1)
    for (let at = 2; at < 302; at += 1) await history.recordVisit('https://run.example/', '', at)
    await history.recordVisit('https://newer.example/', '', 400)
    const [, newestOfRun] = await history.query({ limit: 2 })
    if (newestOfRun === undefined) throw new Error('no entries')

    await expect(history.deleteRun({ visitId: newestOfRun.id, notBefore: 0 })).resolves.toEqual([
      'https://run.example/',
    ])
    expect((await history.query({ limit: 10 })).map((e) => e.url)).toEqual([
      'https://newer.example/',
      'https://other.example/',
    ])
    expect(db.prepare('SELECT COUNT(*) AS n FROM history_visits').get()).toEqual({ n: 2 })
  })

  it('stops a run at another page, at the day start, and follows the search filter', async () => {
    const { history } = setup()
    const at = async (url: string, time: number) => history.recordVisit(url, '', time)
    await at('https://a.example/', 10) // yesterday: not part of today's run
    await at('https://a.example/', 20)
    await at('https://b.example/', 30) // hidden while searching for "a.example"
    await at('https://a.example/', 40)
    const newest = await at('https://a.example/', 50)

    await history.deleteRun({ visitId: newest, notBefore: 15 })
    expect((await history.query({ limit: 10 })).map((e) => e.visitedAt)).toEqual([30, 20, 10])

    const { history: searched } = setup()
    await searched.recordVisit('https://a.example/', '', 10)
    await searched.recordVisit('https://a.example/', '', 20)
    await searched.recordVisit('https://b.example/', '', 30)
    const top = await searched.recordVisit('https://a.example/', '', 40)
    await searched.deleteRun({ visitId: top, notBefore: 15, text: 'a.example' })
    expect((await searched.query({ limit: 10 })).map((e) => e.visitedAt)).toEqual([30, 10])
    await expect(searched.deleteRun({ visitId: 999, notBefore: 0 })).resolves.toEqual([])
  })

  it('expires visits before a time', async () => {
    const { history } = setup()
    await history.recordVisit('https://old.example/', '', 10)
    await history.recordVisit('https://both.example/', '', 15)
    await history.recordVisit('https://both.example/', '', 30)
    await expect(history.deleteBefore(20)).resolves.toEqual(['https://old.example/'])
    expect((await history.query({ limit: 10 })).map((e) => e.visitedAt)).toEqual([30])
  })

  it('seeks with indexes for listing, paging, searching and deleting', () => {
    const { db } = setup()
    const plan = (sql: string) =>
      (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[])
        .map((row) => row.detail)
        .join('\n')
    const columns = 'SELECT v.id FROM history_visits v JOIN history_urls u ON u.id = v.url_id'
    const order = 'ORDER BY v.visited_at DESC, v.id DESC LIMIT 10'
    const before = '(v.visited_at <= 5 AND (v.visited_at < 5 OR v.id < 9))'
    const matching = `v.url_id IN (SELECT id FROM history_urls WHERE url LIKE 'x' OR title LIKE 'x')`

    expect(plan(`${columns} ${order}`)).toContain('history_visits_visited_at')
    expect(plan(`${columns} WHERE ${before} ${order}`)).toMatch(
      /SEARCH v USING INDEX history_visits_visited_at \(visited_at<\?\)/,
    )
    const search = plan(`${columns} WHERE ${matching} AND ${before} ${order}`)
    expect(search).toMatch(/SEARCH v USING COVERING INDEX history_visits_url_id_visited_at/)
    expect(search).not.toMatch(/SCAN v\b/)
    expect(plan('DELETE FROM history_visits WHERE visited_at >= 5')).toContain(
      'history_visits_visited_at',
    )
    expect(plan('DELETE FROM history_visits WHERE visited_at < 5')).toContain(
      'history_visits_visited_at',
    )
  })

  it("counts typed visits and stores each page's match key", async () => {
    const { db, history } = setup()
    await history.recordVisit('https://www.Example.com/A', 'A', 1, true)
    await history.recordVisit('https://www.Example.com/A', '', 2)
    await history.recordVisit('https://www.Example.com/A', '', 3, true)
    expect(
      db.prepare('SELECT visit_count, typed_count, match_key FROM history_urls').get(),
    ).toEqual({ visit_count: 3, typed_count: 2, match_key: 'example.com/a' })
  })
})

describe('history suggestion candidates', () => {
  const seed = async (
    history: ReturnType<typeof createHistoryRepository>,
    pages: readonly [url: string, title: string, at: number, typed?: boolean][],
  ) => {
    for (const [url, title, at, typed] of pages) await history.recordVisit(url, title, at, typed)
  }

  it('finds pages whose key starts with a prefix, most typed and visited first', async () => {
    const { history } = setup()
    await seed(history, [
      ['https://github.com/a', 'A', 1],
      ['https://github.com/b', 'B', 2, true],
      ['https://www.gitlab.com/', 'GitLab', 3],
      ['https://example.com/github', 'Not a prefix', 4],
      ['http://gi.example/', 'Gi', 5],
    ])
    const found = await history.suggestionCandidates({ prefixes: ['git'], term: null, limit: 10 })
    expect(found.map((page) => page.url)).toEqual([
      'https://github.com/b',
      'https://www.gitlab.com/',
      'https://github.com/a',
    ])
    expect(found[0]).toEqual({
      url: 'https://github.com/b',
      title: 'B',
      visitCount: 1,
      typedCount: 1,
      lastVisitAt: 2,
    })
    const limited = await history.suggestionCandidates({ prefixes: ['git'], term: null, limit: 1 })
    expect(limited).toHaveLength(1)
  })

  it('finds a word in the URL or title among recent pages, deduplicated', async () => {
    const { history } = setup()
    await seed(history, [
      ['https://a.example/rust', 'Something', 1],
      ['https://b.example/', 'The Rust Book', 2],
      ['https://rust.example/', 'Rust', 3],
      ['https://c.example/', 'Other', 4],
    ])
    const found = await history.suggestionCandidates({
      prefixes: ['rust'],
      term: 'rust',
      limit: 10,
    })
    expect(found.map((page) => page.url).sort()).toEqual([
      'https://a.example/rust',
      'https://b.example/',
      'https://rust.example/',
    ])
  })

  it('looks for words only among the most recently visited pages', async () => {
    const { db, history } = setup()
    const insert = db.prepare(
      `INSERT INTO history_urls (url, title, visit_count, last_visit_at, match_key)
       VALUES (?, ?, 1, ?, ?)`,
    )
    const old = 'https://old.example/needle'
    insert.run(old, '', 0, urlMatchKey(old))
    for (let n = 1; n <= SUGGESTION_RECENT_WINDOW; n += 1) {
      const url = `https://new${n}.example/`
      insert.run(url, '', n, urlMatchKey(url))
    }
    const found = await history.suggestionCandidates({ prefixes: [], term: 'needle', limit: 10 })
    expect(found).toEqual([])
  })

  it('recounts typed visits when visits are deleted (clearing recent history)', async () => {
    const { history } = setup()
    await history.recordVisit('https://a.example/', 'A', 100)
    await history.recordVisit('https://a.example/', 'A', 10_000, true)
    await history.recordVisit('https://a.example/', 'A', 10_001, true)
    await history.deleteSince(5_000)
    const [page] = await history.suggestionCandidates({ prefixes: ['a.'], term: null, limit: 5 })
    expect(page).toMatchObject({ visitCount: 1, typedCount: 0, lastVisitAt: 100 })
  })

  it("moves a visit's typed flag with it when the visit is replaced", async () => {
    const { history } = setup()
    const typed = await history.recordVisit('https://a.example/', 'A', 1, true)
    await history.replaceVisit(typed, 'https://a.example/next', '', 2)
    const link = await history.recordVisit('https://b.example/', 'B', 3)
    await history.replaceVisit(link, 'https://b.example/typed', '', 4, true)
    const found = await history.suggestionCandidates({
      prefixes: ['a.', 'b.'],
      term: null,
      limit: 5,
    })
    expect(Object.fromEntries(found.map((page) => [page.url, page.typedCount]))).toEqual({
      'https://a.example/next': 1,
      'https://b.example/typed': 1,
    })
  })

  it('deletes a page with all its visits', async () => {
    const { db, history } = setup()
    await seed(history, [
      ['https://a.example/', 'A', 1],
      ['https://a.example/', 'A', 2],
      ['https://b.example/', 'B', 3],
    ])
    await expect(history.deleteUrl('https://a.example/')).resolves.toEqual(['https://a.example/'])
    await expect(history.deleteUrl('https://a.example/')).resolves.toEqual([])
    expect(db.prepare('SELECT COUNT(*) AS n FROM history_visits').get()).toEqual({ n: 1 })
    expect(urls(await history.query({ limit: 10 }))).toEqual(['https://b.example/'])
  })

  it('seeks the match key and recent-visit indexes', () => {
    const { db } = setup()
    const plan = (sql: string) =>
      (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[])
        .map((row) => row.detail)
        .join('\n')
    expect(
      plan(
        `SELECT url FROM history_urls WHERE match_key >= 'a' AND match_key < 'b'
         ORDER BY typed_count DESC, visit_count DESC, last_visit_at DESC LIMIT 40`,
      ),
    ).toMatch(
      /SEARCH history_urls USING INDEX history_urls_match_key \(match_key>\? AND match_key<\?\)/,
    )
    expect(
      plan(
        `SELECT url FROM (SELECT url, title, match_key FROM history_urls
         ORDER BY last_visit_at DESC LIMIT 5000) WHERE instr(match_key, 'a') > 0 LIMIT 40`,
      ),
    ).toContain('history_urls_last_visit_at')
  })

  /** Per keystroke lookup on the main thread (AGENTS.md: never block it). */
  const BUDGET_MS = 50

  it('answers within a time budget with 50,000 pages in history', async () => {
    const { db, history } = setup()
    const insert = db.prepare(
      `INSERT INTO history_urls (url, title, visit_count, last_visit_at, typed_count, match_key)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    db.exec('BEGIN')
    for (let n = 0; n < 50_000; n += 1) {
      // A third of history on one site, so a one-letter prefix spans a large range.
      const url =
        n % 3 === 0
          ? `https://example.com/articles/${n}?ref=feed`
          : `https://site${n % 2_000}.example/page/${n}`
      insert.run(
        url,
        `Page ${n} about topic${n % 50}`,
        1 + (n % 7),
        n,
        n % 11 === 0 ? 1 : 0,
        urlMatchKey(url),
      )
    }
    db.exec('COMMIT')

    const queries = [
      { prefixes: ['e'], term: 'e' },
      { prefixes: ['ex'], term: 'ex' },
      { prefixes: ['example.com/articles/4'], term: 'example.com/articles/4' },
      { prefixes: ['s'], term: 's' },
      { prefixes: ['site19'], term: 'site19' },
      { prefixes: ['zzz'], term: 'zzz' },
      { prefixes: [], term: 'topic42' },
      { prefixes: [], term: 'nothing-matches-this' },
    ]
    const timings: string[] = []
    let slowest = 0
    for (const query of queries) {
      const started = performance.now()
      const found = await history.suggestionCandidates({ ...query, limit: 40 })
      const elapsed = performance.now() - started
      expect(found.length).toBeLessThanOrEqual(80)
      timings.push(`${query.prefixes[0] ?? query.term}: ${elapsed.toFixed(1)} ms`)
      slowest = Math.max(slowest, elapsed)
    }
    // Generous for loaded machines; on an M-series Mac the slowest lookup takes ~5 ms.
    expect(slowest, timings.join(', ')).toBeLessThan(BUDGET_MS)
  })
})
