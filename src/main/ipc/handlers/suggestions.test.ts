import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_SUGGESTION_QUERY_LENGTH } from '@shared/suggestions/match'
import { MAX_SUGGESTIONS } from '@shared/suggestions/rank'
import { SuggestionRefused, type SuggestionSession } from '../../suggestions/suggestion-session'
import { NavigationRefused } from '../../tabs/errors'
import { registerSuggestionHandlers } from './suggestions'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

let router: TestRouter
let session: {
  query: ReturnType<typeof vi.fn>
  open: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
  showOverlay: ReturnType<typeof vi.fn>
  hideOverlay: ReturnType<typeof vi.fn>
  overlayState: ReturnType<typeof vi.fn>
  overlayPointer: ReturnType<typeof vi.fn>
}

beforeEach(() => {
  router = createTestRouter()
  session = {
    query: vi.fn(({ requestId }: { requestId: number }) =>
      Promise.resolve({ requestId, rows: [], inline: null }),
    ),
    open: vi.fn(() => 'navigated'),
    remove: vi.fn(() => Promise.resolve()),
    showOverlay: vi.fn(),
    hideOverlay: vi.fn(),
    overlayState: vi.fn(() => null),
    overlayPointer: vi.fn(),
  }
  // The handlers only use the methods faked above.
  const asSession = session as unknown as SuggestionSession
  registerSuggestionHandlers(router.router, {
    byBrowserUi: (id) => (id === SENDERS.chrome ? asSession : undefined),
    byOverlay: (id) => (id === SENDERS.suggestions ? asSession : undefined),
  })
})

const anchor = { x: 10, y: 40, width: 500, height: 30 }
const VALID: Record<string, unknown> = {
  'suggestions:query': { requestId: 1, tabId: 2, text: 'git', allowInline: true },
  'suggestions:open': { requestId: 1, tabId: 2, index: 0 },
  'suggestions:remove': { requestId: 1, index: 1 },
  'suggestions:show-overlay': { requestId: 1, selected: -1, anchor },
  'suggestions:hide-overlay': undefined,
}
const OVERLAY_VALID: Record<string, unknown> = {
  'suggestions:overlay-get-state': undefined,
  'suggestions:overlay-pointer': { requestId: 1, index: 2, action: 'open' },
}

describe('suggestion IPC handlers', () => {
  it('forwards the browser UI’s intents to its window’s session', async () => {
    await expect(
      router.call('suggestions:query', SENDERS.chrome, VALID['suggestions:query']),
    ).resolves.toEqual({ ok: true, value: { requestId: 1, rows: [], inline: null } })
    await expect(
      router.call('suggestions:open', SENDERS.chrome, VALID['suggestions:open']),
    ).resolves.toEqual({ ok: true, value: 'navigated' })
    for (const channel of [
      'suggestions:remove',
      'suggestions:show-overlay',
      'suggestions:hide-overlay',
    ]) {
      await expect(router.call(channel, SENDERS.chrome, VALID[channel])).resolves.toMatchObject({
        ok: true,
      })
    }
    expect(session.query).toHaveBeenCalledWith(VALID['suggestions:query'])
    expect(session.open).toHaveBeenCalledWith(VALID['suggestions:open'])
    expect(session.remove).toHaveBeenCalledWith(VALID['suggestions:remove'])
    expect(session.showOverlay).toHaveBeenCalledWith(VALID['suggestions:show-overlay'])
    expect(session.hideOverlay).toHaveBeenCalled()
  })

  it('lets the overlay read its rows and report clicks', async () => {
    await expect(
      router.call('suggestions:overlay-get-state', SENDERS.suggestions),
    ).resolves.toEqual({ ok: true, value: null })
    await expect(
      router.call(
        'suggestions:overlay-pointer',
        SENDERS.suggestions,
        OVERLAY_VALID['suggestions:overlay-pointer'],
      ),
    ).resolves.toMatchObject({ ok: true })
    expect(session.overlayPointer).toHaveBeenCalledWith({ requestId: 1, index: 2, action: 'open' })
  })

  it('turns refusals into invalid-request errors', async () => {
    session.open.mockImplementationOnce(() => {
      throw new SuggestionRefused('stale suggestions')
    })
    await expect(
      router.call('suggestions:open', SENDERS.chrome, VALID['suggestions:open']),
    ).resolves.toMatchObject(invalid)
    session.open.mockImplementationOnce(() => {
      throw new NavigationRefused('no')
    })
    await expect(
      router.call('suggestions:open', SENDERS.chrome, VALID['suggestions:open']),
    ).resolves.toMatchObject(invalid)
    session.query.mockRejectedValueOnce(new SuggestionRefused('no tab'))
    await expect(
      router.call('suggestions:query', SENDERS.chrome, VALID['suggestions:query']),
    ).resolves.toMatchObject(invalid)
  })

  it.each([
    ['suggestions:query', { requestId: 1, tabId: 2, text: '', allowInline: true }],
    [
      'suggestions:query',
      {
        requestId: 1,
        tabId: 2,
        text: 'x'.repeat(MAX_SUGGESTION_QUERY_LENGTH + 1),
        allowInline: false,
      },
    ],
    ['suggestions:query', { requestId: 0, tabId: 2, text: 'a', allowInline: false }],
    ['suggestions:query', { requestId: 1, tabId: 2, text: 'a' }],
    ['suggestions:query', { requestId: 1, tabId: 2, text: 'a', allowInline: false, extra: 1 }],
    ['suggestions:open', { requestId: 1, tabId: 2, index: MAX_SUGGESTIONS }],
    ['suggestions:open', { requestId: 1, tabId: 2, index: -1 }],
    ['suggestions:open', { requestId: 1, index: 0 }],
    ['suggestions:open', { requestId: 1.5, tabId: 2, index: 0 }],
    ['suggestions:remove', { requestId: 1 }],
    ['suggestions:show-overlay', { requestId: 1, selected: -2, anchor }],
    ['suggestions:show-overlay', { requestId: 1, selected: 0, anchor: { ...anchor, x: -1 } }],
    ['suggestions:show-overlay', { requestId: 1, selected: 0, anchor: { ...anchor, z: 1 } }],
    ['suggestions:show-overlay', { requestId: 1, selected: 0 }],
    ['suggestions:hide-overlay', { now: true }],
  ])('rejects malformed %s payloads', async (channel, payload) => {
    await expect(router.call(channel, SENDERS.chrome, payload)).resolves.toMatchObject(invalid)
  })

  it.each([
    ['suggestions:overlay-pointer', { requestId: 1, index: 0, action: 'navigate' }],
    ['suggestions:overlay-pointer', { requestId: 1, index: 0, action: 'open', url: 'https://x/' }],
    ['suggestions:overlay-pointer', { requestId: 1, index: MAX_SUGGESTIONS, action: 'open' }],
    ['suggestions:overlay-get-state', { requestId: 1 }],
  ])('rejects malformed overlay %s payloads', async (channel, payload) => {
    await expect(router.call(channel, SENDERS.suggestions, payload)).resolves.toMatchObject(invalid)
  })

  it('accepts a query of the maximum length', async () => {
    const text = 'x'.repeat(MAX_SUGGESTION_QUERY_LENGTH)
    await expect(
      router.call('suggestions:query', SENDERS.chrome, {
        ...(VALID['suggestions:query'] as object),
        text,
      }),
    ).resolves.toMatchObject({ ok: true })
  })

  it('gives the browser UI’s channels to the browser UI only', async () => {
    for (const sender of [
      SENDERS.suggestions,
      SENDERS.newtab,
      SENDERS.history,
      SENDERS.settings,
      SENDERS.unknown,
    ]) {
      for (const [channel, payload] of Object.entries(VALID)) {
        await expect(router.call(channel, sender, payload)).resolves.toMatchObject(forbidden)
      }
    }
    for (const method of Object.values(session)) expect(method).not.toHaveBeenCalled()
  })

  it('gives the overlay’s channels to the overlay only', async () => {
    for (const sender of [SENDERS.chrome, SENDERS.newtab, SENDERS.history, SENDERS.unknown]) {
      for (const [channel, payload] of Object.entries(OVERLAY_VALID)) {
        await expect(router.call(channel, sender, payload)).resolves.toMatchObject(forbidden)
      }
    }
    expect(session.overlayState).not.toHaveBeenCalled()
    expect(session.overlayPointer).not.toHaveBeenCalled()
  })
})
