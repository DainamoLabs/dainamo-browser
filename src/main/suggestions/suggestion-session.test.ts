import { describe, expect, it, vi } from 'vitest'
import type { SuggestionOverlayState, TabState } from '@shared/ipc/contract'
import { SEARCH_ENGINES } from '@shared/search-engines'
import type { RankedSuggestion, RankResult, SuggestionRow } from '@shared/suggestions/rank'
import { testLogger } from '../storage/testing'
import { createSuggestionProvider } from './suggestion-provider'
import {
  RECENT_RESULTS,
  SuggestionRefused,
  SuggestionSession,
  type SuggestionTabs,
} from './suggestion-session'

const row = (overrides: Partial<SuggestionRow> = {}): SuggestionRow => ({
  kind: 'history',
  title: 'Title',
  detail: 'a.example',
  titleMatches: [],
  detailMatches: [],
  fill: 'a.example/',
  removable: true,
  favicon: null,
  ...overrides,
})

const typedRow: RankedSuggestion = {
  row: row({ kind: 'typed-search', removable: false, fill: 'a' }),
  action: { kind: 'typed' },
}
const pageRow = (url: string): RankedSuggestion => ({ row: row(), action: { kind: 'url', url } })

function setup(results: RankResult[] = []) {
  const queue = [...results]
  const provider = vi.fn(() => {
    const next = queue.shift()
    return Promise.resolve(next ?? { suggestions: [typedRow], inline: null })
  })
  const tabs = {
    snapshot: vi.fn(() => ({ tabs: [] as TabState[], activeTabId: 1, groups: [] })),
    has: vi.fn((id: number) => id === 1 || id === 2),
    activate: vi.fn(),
    navigate: vi.fn(),
    openTyped: vi.fn(() => true),
  } satisfies SuggestionTabs
  const overlay = {
    show: vi.fn<(state: SuggestionOverlayState, anchor: unknown) => void>(),
    hide: vi.fn(),
    contentsId: 50,
  }
  const history = { deleteUrl: vi.fn(() => Promise.resolve(true)) }
  const onPointer = vi.fn()
  const onDismissed = vi.fn()
  const session = new SuggestionSession({
    provider,
    tabs,
    history,
    engine: () => ({ id: 'custom', name: 'Fixture', template: 'http://127.0.0.1:1/s?q=%s' }),
    overlay,
    onPointer,
    onDismissed,
    log: testLogger(),
  })
  return { session, provider, tabs, overlay, history, onPointer, onDismissed }
}

const anchor = { x: 100, y: 40, width: 600, height: 30 }
const query = (requestId: number, text = 'a') => ({ requestId, tabId: 1, text, allowInline: true })

describe('SuggestionSession', () => {
  it('answers with rows and the inline completion, asking with the window’s tabs', async () => {
    const { session, provider } = setup([
      { suggestions: [pageRow('https://a.example/'), typedRow], inline: 'a.example/' },
    ])
    await expect(session.query(query(1))).resolves.toEqual({
      requestId: 1,
      rows: [pageRow('https://a.example/').row, typedRow.row],
      inline: 'a.example/',
    })
    expect(provider).toHaveBeenCalledWith('a', { tabs: [], currentTabId: 1, allowInline: true })
  })

  it('refuses a tab of another window', async () => {
    const { session } = setup()
    await expect(session.query({ ...query(1), tabId: 9 })).rejects.toThrow(SuggestionRefused)
  })

  it('resolves rows against the result the browser UI names, even an older one', async () => {
    let resolveOld: (result: RankResult) => void = () => undefined
    const { session, provider, tabs } = setup()
    provider.mockImplementationOnce(
      () =>
        new Promise<RankResult>((resolve) => {
          resolveOld = resolve
        }),
    )
    const old = session.query(query(1, 'o'))
    provider.mockImplementationOnce(() =>
      Promise.resolve({ suggestions: [typedRow, pageRow('https://new.example/')], inline: null }),
    )
    await session.query(query(2, 'n'))
    resolveOld({ suggestions: [typedRow, pageRow('https://old.example/')], inline: null })
    await old
    // Each result keeps its own rows, whatever order the answers arrived in.
    expect(session.open({ requestId: 2, tabId: 1, index: 1 })).toBe('navigated')
    expect(tabs.openTyped).toHaveBeenLastCalledWith(1, 'https://new.example/')
    expect(session.open({ requestId: 1, tabId: 1, index: 1 })).toBe('navigated')
    expect(tabs.openTyped).toHaveBeenLastCalledWith(1, 'https://old.example/')
  })

  it('acts on a result the UI kept while a newer answer arrived (Down, then Enter)', async () => {
    const { session, tabs, overlay } = setup([
      { suggestions: [typedRow, pageRow('https://picked.example/')], inline: null },
      { suggestions: [typedRow, pageRow('https://newer.example/')], inline: null },
    ])
    await session.query(query(1, 'p'))
    // The user pressed Down on result 1 while result 2 was on its way; main answered it.
    await session.query(query(2, 'pi'))
    session.showOverlay({ requestId: 1, selected: 1, anchor })
    expect(overlay.show).toHaveBeenLastCalledWith(expect.objectContaining({ requestId: 1 }), anchor)
    expect(session.open({ requestId: 1, tabId: 1, index: 1 })).toBe('navigated')
    expect(tabs.openTyped).toHaveBeenCalledWith(1, 'https://picked.example/')
  })

  it(`keeps only the ${String(RECENT_RESULTS)} newest results`, async () => {
    const { session } = setup()
    for (let id = 1; id <= RECENT_RESULTS + 1; id += 1) await session.query(query(id))
    expect(() => session.open({ requestId: 1, tabId: 1, index: 0 })).toThrow(SuggestionRefused)
    expect(session.open({ requestId: 2, tabId: 1, index: 0 })).toBe('navigated')
    // An answer older than every kept one is returned but not kept.
    const late = await session.query(query(1))
    expect(late.requestId).toBe(1)
    expect(() => session.open({ requestId: 1, tabId: 1, index: 0 })).toThrow(SuggestionRefused)
  })

  it('opens what was typed exactly like Enter (main classifies the text again)', async () => {
    const { session, tabs } = setup([{ suggestions: [typedRow], inline: null }])
    await session.query(query(1, 'some words'))
    expect(session.open({ requestId: 1, tabId: 2, index: 0 })).toBe('navigated')
    expect(tabs.navigate).toHaveBeenCalledWith(2, 'some words')
  })

  it('re-validates page URLs: only http(s) is opened', async () => {
    const { session, tabs } = setup([
      {
        suggestions: [
          typedRow,
          pageRow('javascript:alert(1)'),
          pageRow('file:///etc/passwd'),
          pageRow('dainamo://settings/'),
          pageRow('https://ok.example/'),
        ],
        inline: null,
      },
    ])
    await session.query(query(1))
    for (const index of [1, 2, 3]) {
      expect(() => session.open({ requestId: 1, tabId: 1, index })).toThrow(SuggestionRefused)
    }
    expect(tabs.openTyped).not.toHaveBeenCalled()
    session.open({ requestId: 1, tabId: 1, index: 4 })
    expect(tabs.openTyped).toHaveBeenCalledWith(1, 'https://ok.example/')
  })

  it('searches with the current engine', async () => {
    const { session, tabs } = setup([
      {
        suggestions: [
          typedRow,
          { row: row({ kind: 'search' }), action: { kind: 'search', query: 'a b' } },
        ],
        inline: null,
      },
    ])
    await session.query(query(1))
    session.open({ requestId: 1, tabId: 1, index: 1 })
    expect(tabs.openTyped).toHaveBeenCalledWith(1, 'http://127.0.0.1:1/s?q=a%20b')
  })

  it('switches only to a tab of this window that still exists', async () => {
    const tabRow = (tabId: number): RankedSuggestion => ({
      row: row({ kind: 'tab', removable: false }),
      action: { kind: 'tab', tabId },
    })
    const { session, tabs } = setup([
      { suggestions: [typedRow, tabRow(2), tabRow(7)], inline: null },
    ])
    await session.query(query(1))
    expect(session.open({ requestId: 1, tabId: 1, index: 1 })).toBe('switched')
    expect(tabs.activate).toHaveBeenCalledWith(2)
    expect(() => session.open({ requestId: 1, tabId: 1, index: 2 })).toThrow(SuggestionRefused)
    expect(tabs.activate).toHaveBeenCalledTimes(1)
  })

  it('refuses unknown rows and tabs of other windows when opening', async () => {
    const { session } = setup([
      { suggestions: [typedRow, pageRow('https://a.example/')], inline: null },
    ])
    await session.query(query(1))
    expect(() => session.open({ requestId: 1, tabId: 1, index: 5 })).toThrow(SuggestionRefused)
    expect(() => session.open({ requestId: 1, tabId: 9, index: 1 })).toThrow(SuggestionRefused)
  })

  it('removes only history rows, through the history service', async () => {
    const { session, history } = setup([
      {
        suggestions: [
          typedRow,
          pageRow('https://a.example/'),
          { ...pageRow('https://b.example/'), row: row({ kind: 'bookmark', removable: false }) },
        ],
        inline: null,
      },
    ])
    await session.query(query(1))
    await session.remove({ requestId: 1, index: 1 })
    expect(history.deleteUrl).toHaveBeenCalledWith('https://a.example/')
    await expect(session.remove({ requestId: 1, index: 2 })).rejects.toThrow(SuggestionRefused)
    await expect(session.remove({ requestId: 1, index: 0 })).rejects.toThrow(SuggestionRefused)
    await expect(session.remove({ requestId: 3, index: 1 })).rejects.toThrow(SuggestionRefused)
  })

  it('shows a kept result in the overlay and ignores unknown ones', async () => {
    const { session, overlay } = setup([
      { suggestions: [typedRow, pageRow('https://a.example/')], inline: null },
    ])
    await session.query(query(1))
    session.showOverlay({ requestId: 2, selected: 0, anchor })
    expect(overlay.show).not.toHaveBeenCalled()
    session.showOverlay({ requestId: 1, selected: 9, anchor })
    const state = { requestId: 1, rows: [typedRow.row, pageRow('').row], selected: 1 }
    expect(overlay.show).toHaveBeenCalledWith(state, anchor)
    expect(session.overlayState()).toEqual(state)
    session.hideOverlay()
    expect(overlay.hide).toHaveBeenCalledTimes(1)
    expect(session.overlayState()).toBeNull()
  })

  it('relays overlay clicks on shown rows only', async () => {
    const { session, onPointer } = setup([
      { suggestions: [typedRow, pageRow('https://a.example/')], inline: null },
    ])
    await session.query(query(1))
    session.overlayPointer({ requestId: 1, index: 1, action: 'open' })
    expect(onPointer).not.toHaveBeenCalled()
    session.showOverlay({ requestId: 1, selected: 0, anchor })
    session.overlayPointer({ requestId: 1, index: 1, action: 'open' })
    session.overlayPointer({ requestId: 1, index: 0, action: 'remove' })
    session.overlayPointer({ requestId: 1, index: 7, action: 'open' })
    session.overlayPointer({ requestId: 2, index: 1, action: 'open' })
    expect(onPointer.mock.calls).toEqual([[{ requestId: 1, index: 1, action: 'open' }]])
  })

  it('tells the browser UI when main dismisses an open dropdown', async () => {
    const { session, onDismissed, overlay } = setup([
      { suggestions: [typedRow, pageRow('https://a.example/')], inline: null },
    ])
    session.dismiss()
    expect(onDismissed).not.toHaveBeenCalled()
    await session.query(query(1))
    session.showOverlay({ requestId: 1, selected: 0, anchor })
    session.dismiss()
    expect(onDismissed).toHaveBeenCalledTimes(1)
    expect(overlay.hide).toHaveBeenCalledTimes(1)
  })

  it('starts over when the browser UI reloads', async () => {
    const { session } = setup()
    await session.query(query(5))
    session.reset()
    await session.query(query(1))
    expect(session.open({ requestId: 1, tabId: 1, index: 0 })).toBe('navigated')
  })
})

describe('createSuggestionProvider', () => {
  const tab = (id: number, url: string, title: string): TabState =>
    ({ id, url, title, favicon: null, error: null }) as TabState

  it('ranks history, bookmarks and the window’s other web tabs', async () => {
    const history = {
      suggestionCandidates: vi.fn(() =>
        Promise.resolve([
          {
            url: 'https://fixture.example/a',
            title: 'Fixture A',
            visitCount: 2,
            typedCount: 1,
            lastVisitAt: 0,
          },
        ]),
      ),
    }
    const bookmarks = {
      search: vi.fn(() =>
        Promise.resolve([
          {
            id: 1,
            url: 'https://fixture.example/b',
            title: 'Fixture B',
            createdAt: 0,
            updatedAt: 0,
          },
        ]),
      ),
    }
    const provider = createSuggestionProvider({
      history,
      bookmarks,
      engine: () => SEARCH_ENGINES.duckduckgo,
      now: () => 0,
    })
    const result = await provider('fixture page', {
      tabs: [
        tab(1, 'https://fixture.example/self', 'Fixture self'),
        tab(2, 'https://fixture.example/c', 'Fixture C page'),
        tab(3, 'dainamo://settings/', 'Fixture settings'),
      ],
      currentTabId: 1,
      allowInline: false,
    })
    expect(history.suggestionCandidates).toHaveBeenCalledWith({
      prefixes: [],
      term: 'fixture',
      limit: 40,
    })
    expect(bookmarks.search).toHaveBeenCalledWith('fixture', 40)
    // Only the tab's title has "page": the others do not match every word.
    expect(result.suggestions.map((s) => s.row.title)).toEqual(['fixture page', 'Fixture C page'])
    expect(result.suggestions[1]?.action).toEqual({ kind: 'tab', tabId: 2 })
  })

  it('asks nothing for blank text', async () => {
    const history = { suggestionCandidates: vi.fn(() => Promise.resolve([])) }
    const provider = createSuggestionProvider({
      history,
      bookmarks: { search: vi.fn(() => Promise.resolve([])) },
      engine: () => SEARCH_ENGINES.duckduckgo,
    })
    await expect(provider('  ', { tabs: [], currentTabId: 1, allowInline: true })).resolves.toEqual(
      { suggestions: [], inline: null },
    )
    expect(history.suggestionCandidates).not.toHaveBeenCalled()
  })
})
