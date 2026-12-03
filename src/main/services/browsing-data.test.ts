import { describe, expect, it, vi } from 'vitest'
import { testLogger } from '../storage/testing'
import {
  createBrowsingDataCleaner,
  SITE_DATA_TYPES,
  type BrowsingDataSession,
} from './browsing-data'

const fakeSession = () => {
  const calls: string[] = []
  const session = {
    clearData: vi.fn((options?: { dataTypes?: readonly string[] }) => {
      calls.push(`clearData:${(options?.dataTypes ?? ['everything']).join(',')}`)
      return Promise.resolve()
    }),
    clearStorageData: vi.fn(() => {
      calls.push('clearStorageData')
      return Promise.resolve()
    }),
    clearAuthCache: vi.fn(() => {
      calls.push('clearAuthCache')
      return Promise.resolve()
    }),
    clearCache: vi.fn(() => {
      calls.push('clearCache')
      return Promise.resolve()
    }),
    clearCodeCaches: vi.fn(() => {
      calls.push('clearCodeCaches')
      return Promise.resolve()
    }),
  }
  return { session: session as unknown as BrowsingDataSession, calls }
}

const HOUR = 60 * 60 * 1000
const clearConversations = vi.fn<(since: number | null) => Promise<number>>(() =>
  Promise.resolve(0),
)

describe('clearing browsing data', () => {
  it('clears history for the range, and site data and caches for all time', async () => {
    const { session, calls } = fakeSession()
    const history = { clear: vi.fn(() => Promise.resolve()) }
    const clear = createBrowsingDataCleaner({
      session: () => session,
      history,
      clearConversations,
      log: testLogger(),
    })
    await clear({ range: 'last-hour', history: true, siteData: true, cache: true })
    expect(history.clear).toHaveBeenCalledWith('last-hour')
    expect(calls).toEqual([
      `clearData:${SITE_DATA_TYPES.join(',')}`,
      'clearStorageData',
      'clearAuthCache',
      'clearData:cache',
      'clearCache',
      'clearCodeCaches',
    ])
    expect(SITE_DATA_TYPES).toContain('cookies')
  })

  it('clears only what was asked for', async () => {
    const { session, calls } = fakeSession()
    const history = { clear: vi.fn(() => Promise.resolve()) }
    const clear = createBrowsingDataCleaner({
      session: () => session,
      history,
      clearConversations,
      log: testLogger(),
    })
    await clear({ range: 'all', history: false, siteData: false, cache: true })
    expect(history.clear).not.toHaveBeenCalled()
    expect(calls).toEqual(['clearData:cache', 'clearCache', 'clearCodeCaches'])

    calls.length = 0
    await clear({ range: 'last-week', history: true, siteData: false, cache: false })
    expect(history.clear).toHaveBeenCalledWith('last-week')
    expect(calls).toEqual([])
  })

  it('reports failures to the caller', async () => {
    const { session } = fakeSession()
    vi.mocked(session.clearStorageData).mockRejectedValueOnce(new Error('disk full'))
    const clear = createBrowsingDataCleaner({
      session: () => session,
      history: { clear: () => Promise.resolve() },
      clearConversations,
      log: testLogger(),
    })
    await expect(
      clear({ range: 'all', history: false, siteData: true, cache: false }),
    ).rejects.toThrow('disk full')
  })

  it('deletes AI conversations with activity in the range, only when asked (P3-1)', async () => {
    const { session, calls } = fakeSession()
    const history = { clear: vi.fn(() => Promise.resolve()) }
    const conversations = vi.fn<(since: number | null) => Promise<number>>(() => Promise.resolve(2))
    const clear = createBrowsingDataCleaner({
      session: () => session,
      history,
      clearConversations: conversations,
      log: testLogger(),
      now: () => 10 * HOUR,
    })
    await clear({ range: 'last-hour', history: false, siteData: false, cache: true })
    expect(conversations).not.toHaveBeenCalled()
    await clear({
      range: 'last-hour',
      history: false,
      siteData: false,
      cache: false,
      aiConversations: true,
    })
    expect(conversations).toHaveBeenLastCalledWith(9 * HOUR)
    expect(history.clear).not.toHaveBeenCalled()
    calls.length = 0
    await clear({
      range: 'all',
      history: false,
      siteData: false,
      cache: false,
      aiConversations: true,
    })
    expect(conversations).toHaveBeenLastCalledWith(null)
    expect(calls).toEqual([])
  })
})
