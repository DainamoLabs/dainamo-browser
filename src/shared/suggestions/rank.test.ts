import { describe, expect, it } from 'vitest'
import {
  DAY_MS,
  fillTextOf,
  frecency,
  hasPageSuggestions,
  MAX_SUGGESTIONS,
  rankSuggestions,
  type RankInput,
  type SuggestionCandidate,
} from './rank'

const NOW = 1_800_000_000_000
const engine = { name: 'DuckDuckGo', template: 'https://duckduckgo.com/?q=%s' }

const history = (
  url: string,
  title = '',
  stats: { visits?: number; typed?: number; ageDays?: number } = {},
): SuggestionCandidate => ({
  source: 'history',
  url,
  title,
  visitCount: stats.visits ?? 1,
  typedCount: stats.typed ?? 0,
  lastVisitAt: NOW - (stats.ageDays ?? 0) * DAY_MS,
})

const rank = (text: string, candidates: SuggestionCandidate[], extra: Partial<RankInput> = {}) =>
  rankSuggestions({ text, candidates, engine, allowInline: false, now: NOW, ...extra })

const kinds = (result: ReturnType<typeof rank>) => result.suggestions.map((s) => s.row.kind)
const titles = (result: ReturnType<typeof rank>) => result.suggestions.map((s) => s.row.title)

describe('frecency', () => {
  it('weights visits by recency and counts typed visits more', () => {
    const recent = frecency({ visitCount: 1, typedCount: 0, lastVisitAt: NOW }, NOW)
    const old = frecency({ visitCount: 1, typedCount: 0, lastVisitAt: NOW - 60 * DAY_MS }, NOW)
    const typed = frecency({ visitCount: 1, typedCount: 1, lastVisitAt: NOW }, NOW)
    expect(recent).toBeGreaterThan(old)
    expect(typed).toBeGreaterThan(recent)
    expect(frecency({ visitCount: 3, typedCount: 0, lastVisitAt: NOW }, NOW)).toBeGreaterThan(
      recent,
    )
  })

  it('is bounded and tolerates clocks going backwards', () => {
    expect(frecency({ visitCount: 1e9, typedCount: 1e9, lastVisitAt: NOW }, NOW)).toBe(
      100 * (100 + 3 * 50),
    )
    expect(frecency({ visitCount: 1, typedCount: 0, lastVisitAt: NOW + DAY_MS }, NOW)).toBe(100)
  })
})

describe('rankSuggestions', () => {
  it('always puts what was typed first without inline completion', () => {
    const result = rank('git', [history('https://github.com/', 'GitHub', { typed: 3 })])
    expect(kinds(result)).toEqual(['typed-search', 'history'])
    expect(result.suggestions[0]?.row).toMatchObject({
      title: 'git',
      detail: 'Search DuckDuckGo',
      fill: 'git',
    })
    expect(result.suggestions[0]?.action).toEqual({ kind: 'typed' })
    expect(result.inline).toBeNull()
  })

  it('describes the typed row with the address-bar hint (what Enter does)', () => {
    const url = rank('example.com/a', [])
    expect(url.suggestions[0]?.row).toMatchObject({
      kind: 'typed-url',
      detail: 'Go to example.com',
    })
    const external = rank('mailto:a@b.example', [])
    expect(external.suggestions[0]?.row.detail).toBe('Open mailto: link in another app')
    expect(rank('', []).suggestions).toEqual([])
    expect(rank('   ', []).suggestions).toEqual([])
  })

  it('ranks host matches above URL-prefix, word and substring matches', () => {
    const result = rank('git', [
      history('https://example.com/ithubgitx', 'substring', { visits: 50, typed: 9 }),
      history('https://example.com/git', 'word', { visits: 40, typed: 9 }),
      history('https://github.com/', 'host', { visits: 1, ageDays: 80 }),
    ])
    expect(titles(result)).toEqual(['git', 'host', 'word', 'substring'])
  })

  it('orders matches of the same kind by frecency', () => {
    const result = rank('ex', [
      history('https://example.org/', 'old', { visits: 5, ageDays: 60 }),
      history('https://example.com/', 'often', { visits: 5 }),
      history('https://example.net/', 'typed', { visits: 1, typed: 2 }),
      history('https://exam.example/', 'once', { visits: 1 }),
    ])
    expect(titles(result).slice(1)).toEqual(['typed', 'often', 'old', 'once'])
  })

  it('matches the title by words', () => {
    const result = rank('rust guide', [
      history('https://doc.example/', 'The Rust guide'),
      history('https://other.example/', 'Rust only'),
    ])
    expect(titles(result)).toEqual(['rust guide', 'The Rust guide'])
    expect(result.suggestions[1]?.row.titleMatches).toEqual([
      [4, 8],
      [9, 14],
    ])
  })

  it('emphasises the match in the URL with scheme and www. stripped from the query', () => {
    const result = rank('https://www.exa', [history('https://www.example.com/a', '')])
    const row = result.suggestions[1]?.row
    expect(row).toMatchObject({ title: 'www.example.com/a', detail: '' })
    expect(row?.titleMatches).toEqual([[4, 7]])
  })

  it('shows IDN hosts in their punycode form, as the address bar does', () => {
    const result = rank('bücher.example', [history('https://xn--bcher-kva.example/', '')])
    expect(result.suggestions[1]?.row).toMatchObject({
      kind: 'history',
      title: 'xn--bcher-kva.example',
      fill: 'xn--bcher-kva.example/',
    })
  })

  it('dedupes by URL: an open tab wins, then a bookmark, keeping history stats', () => {
    const result = rank('page', [
      history('https://a.example/page', 'History title', { visits: 5 }),
      { source: 'bookmark', url: 'https://a.example/page#top', title: 'Bookmark title' },
      history('https://b.example/page', 'B'),
      { source: 'bookmark', url: 'https://b.example/page', title: '' },
      { source: 'tab', url: 'https://b.example/page', title: 'Tab B', tabId: 7, favicon: 'data:x' },
    ])
    expect(result.suggestions.map((s) => [s.row.kind, s.row.title])).toEqual([
      ['typed-search', 'page'],
      ['bookmark', 'Bookmark title'],
      ['tab', 'Tab B'],
    ])
    expect(result.suggestions[2]?.action).toEqual({ kind: 'tab', tabId: 7 })
    expect(result.suggestions[2]?.row.favicon).toBe('data:x')
    expect(result.suggestions[1]?.action).toEqual({
      kind: 'url',
      url: 'https://a.example/page#top',
    })
  })

  it('only offers to remove plain history rows', () => {
    const result = rank('a.example', [
      history('https://a.example/1', 'one'),
      { source: 'bookmark', url: 'https://a.example/2', title: 'two' },
      { source: 'tab', url: 'https://a.example/3', title: 'three', tabId: 2 },
    ])
    const removable = Object.fromEntries(
      result.suggestions.map((s) => [s.row.title, s.row.removable]),
    )
    expect(removable).toMatchObject({ one: true, two: false, three: false, 'a.example': false })
  })

  it('leaves out a page that is exactly what was typed (but not an open tab of it)', () => {
    const result = rank('a.example/x', [
      history('https://a.example/x', 'X'),
      history('https://a.example/xy', 'XY'),
    ])
    expect(titles(result)).toEqual(['a.example/x', 'XY', 'a.example/x'])
    expect(kinds(result)).toEqual(['typed-url', 'history', 'search'])
    const withTab = rank('a.example/x', [
      { source: 'tab', url: 'https://a.example/x', title: 'X tab', tabId: 3 },
    ])
    expect(kinds(withTab)).toEqual(['typed-url', 'tab', 'search'])
  })

  it('never shows or fills the credentials of a tab URL', () => {
    const result = rank('secret', [
      { source: 'tab', url: 'https://user:pw@a.example/secret#top', title: '', tabId: 4 },
    ])
    const row = result.suggestions[1]?.row
    expect(row?.kind).toBe('tab')
    expect(row?.fill).toBe('a.example/secret#top')
    expect(JSON.stringify(row)).not.toContain('pw')
    expect(result.suggestions[1]?.action).toEqual({ kind: 'tab', tabId: 4 })
  })

  it('offers a search for URL-like text, last, but not for explicit schemes', () => {
    const result = rank('example.com', [])
    expect(result.suggestions[1]?.row).toMatchObject({ kind: 'search', title: 'example.com' })
    expect(result.suggestions[1]?.action).toEqual({ kind: 'search', query: 'example.com' })
    expect(kinds(rank('https://example.com', []))).toEqual(['typed-url'])
    expect(kinds(rank('just words', []))).toEqual(['typed-search'])
  })

  it('returns at most MAX_SUGGESTIONS rows', () => {
    const many = Array.from({ length: 30 }, (_, i) => history(`https://site${i}.example/`, `S${i}`))
    const result = rank('site', many)
    expect(result.suggestions).toHaveLength(MAX_SUGGESTIONS)
    expect(rank('site', many, { max: 3 }).suggestions).toHaveLength(3)
  })

  it('fills the address bar with the URL without https://', () => {
    expect(fillTextOf('https://a.example/x')).toBe('a.example/x')
    expect(fillTextOf('http://a.example/x')).toBe('http://a.example/x')
    const result = rank('a.ex', [history('http://a.example/x', 'A')])
    expect(result.suggestions[1]?.row.fill).toBe('http://a.example/x')
  })

  it('tells page rows apart from what-you-typed rows', () => {
    expect(hasPageSuggestions(rank('zz', []).suggestions.map((s) => s.row))).toBe(false)
    expect(hasPageSuggestions(rank('example.com', []).suggestions.map((s) => s.row))).toBe(false)
    expect(
      hasPageSuggestions(rank('a', [history('https://a.example/')]).suggestions.map((s) => s.row)),
    ).toBe(true)
  })
})

describe('inline completion', () => {
  const inline = (text: string, candidates: SuggestionCandidate[]) =>
    rank(text, candidates, { allowInline: true })

  it('completes a confident host match to the site root, which becomes row 0', () => {
    const result = inline('git', [
      history('https://github.com/anthropics/x', 'Repo', { visits: 1, typed: 1 }),
    ])
    expect(result.inline).toBe('github.com/')
    expect(kinds(result)).toEqual(['history', 'typed-search', 'history'])
    expect(result.suggestions[0]?.row).toMatchObject({
      fill: 'github.com/',
      title: 'github.com',
      removable: false,
    })
    expect(result.suggestions[0]?.action).toEqual({ kind: 'url', url: 'https://github.com/' })
    expect(result.suggestions[1]?.row.title).toBe('git')
  })

  it('uses the root page title and drops its duplicate row', () => {
    const result = inline('git', [
      history('https://github.com/', 'GitHub', { visits: 2, typed: 1 }),
      history('https://github.com/x', 'X', { visits: 1 }),
    ])
    expect(titles(result)).toEqual(['GitHub', 'git', 'X'])
  })

  it('needs a typed visit or a bookmark on the host; link visits do not count', () => {
    expect(inline('git', [history('https://github.com/', 'G', { visits: 1 })]).inline).toBeNull()
    expect(inline('git', [history('https://github.com/', 'G', { visits: 50 })]).inline).toBeNull()
    expect(
      inline('git', [
        history('https://github.com/a', 'A', { visits: 1, typed: 1 }),
        history('https://github.com/b', 'B', { visits: 1 }),
      ]).inline,
    ).toBe('github.com/')
    expect(
      inline('git', [{ source: 'bookmark', url: 'https://github.com/x', title: 'X' }]).inline,
    ).toBe('github.com/')
  })

  it('lets the exact host the user typed win over longer hosts (lookalikes)', () => {
    const lookalike = history('https://paypal.com.evil.io/a', 'Pay', { visits: 5, typed: 3 })
    const real = history('https://paypal.com/', 'PayPal', { visits: 2 })
    const typedText = inline('paypal.com', [lookalike, real])
    expect(typedText.inline).toBeNull()
    // Row 0 is what was typed, so Enter goes to paypal.com.
    expect(typedText.suggestions[0]?.row.kind).toBe('typed-url')
    // Also with only the lookalike known, even typed before: no labels after a dotted name.
    expect(inline('paypal.com', [lookalike]).inline).toBeNull()
    expect(inline('PayPal.com', [lookalike]).inline).toBeNull()
    expect(
      inline('www.paypal.com', [history('https://www.paypal.com.evil.io/', '', { typed: 2 })])
        .inline,
    ).toBeNull()
    // Nor past another known host the text also starts.
    expect(inline('paypal', [lookalike, real]).inline).toBeNull()
    // The real site typed before still completes from part of its name.
    expect(
      inline('payp', [history('https://paypal.com/', 'PayPal', { visits: 2, typed: 1 })]).inline,
    ).toBe('paypal.com/')
    // A different label is completed within a label only (example.co is not a known host).
    expect(inline('example.c', [history('https://example.com/', '', { typed: 1 })]).inline).toBe(
      'example.com/',
    )
    expect(
      inline('example.co', [
        history('https://example.com/', '', { typed: 1 }),
        history('https://example.co/', '', { visits: 1 }),
      ]).inline,
    ).toBeNull()
  })

  it('completes IP addresses only with a port, after the whole address', () => {
    const typed = { typed: 2 }
    expect(inline('192.168.1.1', [history('http://192.168.1.10/', '', typed)]).inline).toBeNull()
    expect(inline('127.0', [history('http://127.0.0.1:8080/a', '', typed)]).inline).toBeNull()
    expect(inline('127.0.0.1', [history('http://127.0.0.1:8080/a', '', typed)]).inline).toBe(
      '127.0.0.1:8080/',
    )
    expect(inline('[::1', [history('http://[::1]:8080/', '', typed)]).inline).toBeNull()
  })

  it('never completes into a path, a finished host, a non-host match or after a space', () => {
    const typed = { visits: 3, typed: 3 }
    expect(
      inline('github.com/an', [history('https://github.com/anthropics', '', typed)]).inline,
    ).toBeNull()
    expect(inline('github.com', [history('https://github.com/', '', typed)]).inline).toBeNull()
    expect(inline('hub', [history('https://github.com/', 'hub', typed)]).inline).toBeNull()
    expect(inline('git ', [history('https://github.com/', '', typed)]).inline).toBeNull()
    expect(rank('git', [history('https://github.com/', '', typed)]).inline).toBeNull()
  })

  it('keeps what the user typed, scheme and www. included', () => {
    const typed = { typed: 1 }
    expect(inline('Git', [history('https://github.com/', '', typed)]).inline).toBe('Github.com/')
    expect(inline('www.git', [history('https://www.github.com/', '', typed)]).inline).toBe(
      'www.github.com/',
    )
    expect(inline('git', [history('https://www.github.com/', '', typed)]).inline).toBe(
      'github.com/',
    )
    expect(inline('http://127.0.0.1', [history('http://127.0.0.1:8080/a', '', typed)]).inline).toBe(
      'http://127.0.0.1:8080/',
    )
  })

  it('does not complete the host when the user typed www. but the site has none', () => {
    expect(inline('www.git', [history('https://github.com/', '', { typed: 1 })]).inline).toBeNull()
  })
})
