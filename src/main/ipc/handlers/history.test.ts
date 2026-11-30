import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HistoryEntry } from '../../storage/history-repository'
import { registerHistoryHandlers } from './history'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

const entry = (id: number): HistoryEntry => ({
  id,
  urlId: id,
  url: `https://${id}.example/`,
  title: `Page ${id}`,
  visitedAt: 1_000 - id,
})

let ipc: TestRouter
const history = {
  query: vi.fn((query: { limit: number }) =>
    Promise.resolve([1, 2, 3, 4].slice(0, query.limit).map(entry)),
  ),
  deleteEntry: vi.fn(() => Promise.resolve()),
  clear: vi.fn(() => Promise.resolve()),
}

beforeEach(() => {
  vi.clearAllMocks()
  ipc = createTestRouter()
  registerHistoryHandlers(ipc.router, history)
})

describe('history IPC handlers', () => {
  it('pages through history with a cursor', async () => {
    await expect(ipc.call('history:query', SENDERS.history, { limit: 2 })).resolves.toEqual({
      ok: true,
      value: { entries: [entry(1), entry(2)], next: { visitedAt: 998, id: 2 } },
    })
    expect(history.query).toHaveBeenLastCalledWith({ limit: 3 })

    await expect(
      ipc.call('history:query', SENDERS.history, {
        text: 'page',
        after: { visitedAt: 998, id: 2 },
        limit: 10,
      }),
    ).resolves.toMatchObject({ ok: true, value: { next: null } })
    expect(history.query).toHaveBeenLastCalledWith({
      text: 'page',
      after: { visitedAt: 998, id: 2 },
      limit: 11,
    })
  })

  it('deletes entries and clears ranges', async () => {
    await expect(
      ipc.call('history:delete-entry', SENDERS.history, { visitId: 4, notBefore: 100 }),
    ).resolves.toEqual({ ok: true, value: undefined })
    await ipc.call('history:delete-entry', SENDERS.history, {
      visitId: 5,
      notBefore: 0,
      text: 'news',
    })
    expect(history.deleteEntry.mock.calls).toEqual([
      [{ visitId: 4, notBefore: 100 }],
      [{ visitId: 5, notBefore: 0, text: 'news' }],
    ])
    await ipc.call('history:clear', SENDERS.history, { range: 'last-hour' })
    await ipc.call('history:clear', SENDERS.history, { range: 'all' })
    expect(history.clear.mock.calls).toEqual([['last-hour'], ['all']])
  })

  it.each([
    ['history:query', undefined],
    ['history:query', { limit: 0 }],
    ['history:query', { limit: 501 }],
    ['history:query', { limit: 10, text: 'x'.repeat(257) }],
    ['history:query', { limit: 10, after: { visitedAt: 1 } }],
    ['history:query', { limit: 10, sql: 'DROP TABLE history_urls' }],
    ['history:delete-entry', {}],
    ['history:delete-entry', { visitId: 1.5, notBefore: 0 }],
    ['history:delete-entry', { visitId: 0, notBefore: 0 }],
    ['history:delete-entry', { visitId: 1, notBefore: -1 }],
    ['history:delete-entry', { visitId: 1, notBefore: 0, text: 'x'.repeat(257) }],
    ['history:delete-entry', { visitId: 1, notBefore: 0, visitIds: [1, 2] }],
    ['history:clear', { range: 'last-year' }],
    ['history:clear', {}],
  ])('rejects malformed %s payloads', async (channel, payload) => {
    await expect(ipc.call(channel, SENDERS.history, payload)).resolves.toMatchObject(invalid)
  })

  it('is only available to dainamo://history', async () => {
    for (const sender of [
      SENDERS.chrome,
      SENDERS.bookmarks,
      SENDERS.settings,
      SENDERS.newtab,
      SENDERS.unknown,
    ]) {
      await expect(ipc.call('history:query', sender, { limit: 1 })).resolves.toMatchObject(
        forbidden,
      )
      await expect(
        ipc.call('history:delete-entry', sender, { visitId: 1, notBefore: 0 }),
      ).resolves.toMatchObject(forbidden)
      await expect(ipc.call('history:clear', sender, { range: 'all' })).resolves.toMatchObject(
        forbidden,
      )
    }
    expect(history.query).not.toHaveBeenCalled()
    expect(history.deleteEntry).not.toHaveBeenCalled()
    expect(history.clear).not.toHaveBeenCalled()
  })
})
