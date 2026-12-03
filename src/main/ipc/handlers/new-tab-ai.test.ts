import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHAT_LIMITS } from '@shared/chat'
import { createChatService, type ChatService } from '../../ai/chat/chat-service'
import { chunked, createFakeProvider, type FakeProvider } from '../../ai/testing/fake-provider'
import {
  createFakeModelListing,
  createFakeModelRegistry,
  type FakeModelRegistry,
} from '../../ai/testing/fake-registry'
import { testLogger } from '../../storage/testing'
import { registerNewTabAiHandlers, type ShowChatOptions, type TabPlace } from './new-tab-ai'
import {
  createTestRouter,
  forbidden,
  invalid,
  OTHER_CHROME,
  OTHER_NEWTAB,
  OTHER_SETTINGS,
  SENDERS,
  type TestRouter,
} from './test-router'

let ipc: TestRouter
let service: ChatService
let provider: FakeProvider
let registry: FakeModelRegistry
/** Each tab sender's place; the new-tab page in the first window, another in the second. */
let places: Map<number, TabPlace>
let clock: number
let privateWindows: Set<number>
/** The provider's endpoint origin, as page awareness sees it (P2-3). */
let providerOrigin: string
const showChat = vi.fn<(uiId: number, options: ShowChatOptions) => Promise<void>>(() =>
  Promise.resolve(),
)
const log = testLogger()

const DEFAULT = { providerId: 'prov', modelId: 'dflt' }
const DEFAULT_MODEL = {
  providerId: 'prov',
  modelId: 'dflt',
  providerName: 'Prov',
  modelName: 'dflt',
  location: 'remote',
}

const place = (uiId: number, changes: Partial<TabPlace> = {}): TabPlace => ({
  uiId,
  active: true,
  windowFocused: true,
  isNewTab: true,
  ...changes,
})

beforeEach(() => {
  vi.clearAllMocks()
  clock = 10_000
  privateWindows = new Set()
  providerOrigin = 'https://api.prov.example'
  provider = createFakeProvider({
    id: 'prov',
    displayName: 'Prov',
    location: 'remote',
    models: [{ id: 'dflt', displayName: 'Default' }],
    respond: () => chunked('answer', 50, 0),
  })
  registry = createFakeModelRegistry([provider], DEFAULT)
  service = createChatService({
    page: {
      isCurrent: () => true,
      originOf: () => providerOrigin,
      consented: () => false,
      remember: () => undefined,
    },
    registry,
    listing: createFakeModelListing(registry),
    isWindow: (uiId) => uiId === SENDERS.chrome || uiId === OTHER_CHROME,
    isPrivate: (uiId) => privateWindows.has(uiId),
    emitState: () => undefined,
    emitDelta: () => undefined,
    log,
  })
  places = new Map<number, TabPlace>([
    [SENDERS.newtab, place(SENDERS.chrome)],
    [OTHER_NEWTAB, place(OTHER_CHROME)],
    // Other internal pages are tabs too; the contract refuses them before main looks.
    [SENDERS.settings, place(SENDERS.chrome, { isNewTab: false })],
    [OTHER_SETTINGS, place(SENDERS.chrome, { isNewTab: false })],
    [SENDERS.history, place(SENDERS.chrome, { isNewTab: false })],
  ])
  ipc = createTestRouter()
  registerNewTabAiHandlers(ipc.router, {
    service,
    placeOfTab: (contentsId) => places.get(contentsId),
    showChat,
    log,
    now: () => clock,
  })
})

afterEach(() => {
  service.dispose()
})

const ok = (value: unknown) => ({ ok: true, value })
const texts = (uiId: number) =>
  service
    .session(uiId)
    ?.snapshot()
    .messages.map((message) => message.text) ?? []
const status = (model: unknown, hasProviders = true) => ({ model, hasProviders })
const ask = (sender: number, text: string, expected: unknown = DEFAULT) =>
  ipc.call('newtab:ask-ai', sender, { text, expected })

const ALL_SENDERS = [...Object.values(SENDERS), OTHER_CHROME, OTHER_SETTINGS]
const NOT_NEWTAB = ALL_SENDERS.filter((id) => id !== SENDERS.newtab)

describe('Ask AI on the new-tab page', () => {
  it("sends the question to the sender window's chat and opens the sidebar", async () => {
    await expect(ask(SENDERS.newtab, 'What is a turbine?')).resolves.toEqual(
      ok({ outcome: 'sent', status: status(DEFAULT_MODEL) }),
    )
    expect(showChat).toHaveBeenCalledExactlyOnceWith(SENDERS.chrome, { isPrivate: false })
    await vi.waitFor(() => {
      expect(service.session(SENDERS.chrome)?.snapshot().streaming).toBe(false)
    })
    expect(texts(SENDERS.chrome)).toEqual(['What is a turbine?', 'answer'])
    expect(provider.requests).toHaveLength(1)
    // The other window's chat is untouched.
    expect(texts(OTHER_CHROME)).toEqual([])
  })

  it('routes each new-tab page to its own window', async () => {
    await ask(OTHER_NEWTAB, 'from the second window')
    expect(showChat).toHaveBeenCalledExactlyOnceWith(OTHER_CHROME, { isPrivate: false })
    expect(texts(OTHER_CHROME)[0]).toBe('from the second window')
    expect(texts(SENDERS.chrome)).toEqual([])
  })

  it("routes a private window's question to its private chat, opening only its sidebar", async () => {
    privateWindows.add(OTHER_CHROME)
    await expect(ask(OTHER_NEWTAB, 'private question')).resolves.toMatchObject(
      ok({ outcome: 'sent' }),
    )
    expect(showChat).toHaveBeenCalledExactlyOnceWith(OTHER_CHROME, { isPrivate: true })
    const snapshot = service.session(OTHER_CHROME)?.snapshot()
    expect(snapshot?.isPrivate).toBe(true)
    expect(snapshot?.messages[0]?.text).toBe('private question')
    expect(texts(SENDERS.chrome)).toEqual([])
  })

  it('without a model, puts the question in the input and sends nothing', async () => {
    registry.set([provider], null)
    await expect(ask(SENDERS.newtab, 'Anyone there?', null)).resolves.toEqual(
      ok({ outcome: 'no-model', status: status(null) }),
    )
    expect(showChat).toHaveBeenCalledExactlyOnceWith(SENDERS.chrome, {
      draft: 'Anyone there?',
      isPrivate: false,
    })
    expect(texts(SENDERS.chrome)).toEqual([])
    expect(provider.requests).toHaveLength(0)
  })

  it('while an answer streams, the next question waits in the input', async () => {
    const slow = createFakeProvider({
      id: 'prov',
      displayName: 'Prov',
      location: 'remote',
      models: [],
      respond: () => [{ hang: true }],
    })
    registry.set([slow], DEFAULT)
    await expect(ask(SENDERS.newtab, 'first')).resolves.toMatchObject(ok({ outcome: 'sent' }))
    clock += 1000
    await expect(ask(SENDERS.newtab, 'second')).resolves.toMatchObject(ok({ outcome: 'busy' }))
    expect(showChat).toHaveBeenLastCalledWith(SENDERS.chrome, {
      draft: 'second',
      isPrivate: false,
    })
    expect(texts(SENDERS.chrome)).toEqual(['first', ''])
  })

  describe('the model the page showed (D-129)', () => {
    it('sends nothing when the window now uses another model', async () => {
      const other = { providerId: 'prov', modelId: 'other' }
      await expect(ask(SENDERS.newtab, 'hello', other)).resolves.toEqual(
        ok({ outcome: 'model-changed', status: status(DEFAULT_MODEL) }),
      )
      expect(showChat).not.toHaveBeenCalled()
      expect(texts(SENDERS.chrome)).toEqual([])
    })

    it('sends nothing when the page showed no model but one is set up now', async () => {
      await expect(ask(SENDERS.newtab, 'hello', null)).resolves.toMatchObject(
        ok({ outcome: 'model-changed' }),
      )
      expect(showChat).not.toHaveBeenCalled()
      expect(texts(SENDERS.chrome)).toEqual([])
    })

    it('sends nothing (not even a draft) when the shown model is gone', async () => {
      registry.set([provider], null)
      await expect(ask(SENDERS.newtab, 'hello')).resolves.toEqual(
        ok({ outcome: 'model-changed', status: status(null) }),
      )
      expect(showChat).not.toHaveBeenCalled()
    })

    it('follows a model chosen in the window', async () => {
      const chosen = { providerId: 'prov', modelId: 'other' }
      service.session(SENDERS.chrome)?.selectModel(chosen)
      await expect(ask(SENDERS.newtab, 'hello')).resolves.toMatchObject(
        ok({ outcome: 'model-changed', status: { model: { modelId: 'other' } } }),
      )
      await expect(ask(SENDERS.newtab, 'hello', chosen)).resolves.toMatchObject(
        ok({ outcome: 'sent' }),
      )
    })
  })

  it('takes at most one question a second from a window', async () => {
    await expect(ask(SENDERS.newtab, 'one')).resolves.toMatchObject(ok({ outcome: 'sent' }))
    clock += 999
    await expect(ask(SENDERS.newtab, 'two')).resolves.toEqual(
      ok({ outcome: 'too-soon', status: status(DEFAULT_MODEL) }),
    )
    // Another window is not held up.
    await expect(ask(OTHER_NEWTAB, 'elsewhere')).resolves.toMatchObject(ok({ outcome: 'sent' }))
    expect(showChat).toHaveBeenCalledTimes(2)
    expect(texts(SENDERS.chrome)[0]).toBe('one')
    expect(texts(SENDERS.chrome)).not.toContain('two')
    await vi.waitFor(() => {
      expect(service.session(SENDERS.chrome)?.snapshot().streaming).toBe(false)
    })
    clock += 1
    await expect(ask(SENDERS.newtab, 'three')).resolves.toMatchObject(ok({ outcome: 'sent' }))
  })

  it('reports a sent question as sent even if the sidebar could not be shown', async () => {
    showChat.mockRejectedValueOnce(new Error('the window is gone'))
    await expect(ask(SENDERS.newtab, 'once only')).resolves.toMatchObject(ok({ outcome: 'sent' }))
    expect(texts(SENDERS.chrome)[0]).toBe('once only')
  })

  it("puts a question held by the sidebar's page text confirmation in its card, not the input", async () => {
    // The chat holds page text sent to the provider, which has since moved (D-122).
    const session = service.session(SENDERS.chrome)
    if (session === undefined) throw new Error('no session')
    const attachmentId = session.attach({
      kind: 'page',
      tabId: 1,
      contentsId: 10,
      document: 1,
      url: 'https://news.example/story',
      title: 'A story',
      text: 'The story.',
      truncated: false,
    })
    expect(session.send('Summarize', { attachmentId })).toBe('needs-confirmation')
    const pending = session.snapshot().confirmation
    if (pending === null) throw new Error('no confirmation')
    expect(session.confirm(pending.id, false)).toBe('sent')
    await vi.waitFor(() => {
      expect(session.snapshot().streaming).toBe(false)
    })
    providerOrigin = 'https://elsewhere.example'

    // The page says to confirm in the sidebar (D-134), and keeps nothing.
    await expect(ask(SENDERS.newtab, 'And then?')).resolves.toMatchObject(
      ok({ outcome: 'needs-confirmation' }),
    )
    expect(showChat).toHaveBeenCalledExactlyOnceWith(SENDERS.chrome, { isPrivate: false })
    expect(session.snapshot().confirmation).toMatchObject({ content: 'conversation' })
    // Nothing went to the moved provider; confirming sends the question.
    expect(provider.requests).toHaveLength(1)
    const card = session.snapshot().confirmation
    if (card === null) throw new Error('no confirmation')
    expect(session.confirm(card.id, false)).toBe('sent')
    expect(texts(SENDERS.chrome)).toContain('And then?')
  })

  it('fails when a question that was not sent could not be put in the sidebar', async () => {
    registry.set([provider], null)
    showChat.mockRejectedValueOnce(new Error('the window is gone'))
    await expect(ask(SENDERS.newtab, 'keep me', null)).resolves.toMatchObject({ ok: false })
    expect(texts(SENDERS.chrome)).toEqual([])
  })

  it.each([
    ['an empty question', { text: '', expected: DEFAULT }],
    ['a blank question', { text: '  \n\t ', expected: DEFAULT }],
    [
      'an oversized question',
      { text: 'x'.repeat(CHAT_LIMITS.maxInputLength + 1), expected: DEFAULT },
    ],
    ['a number', { text: 42, expected: DEFAULT }],
    ['no text', { expected: DEFAULT }],
    ['no expected model', { text: 'hi' }],
    ['a malformed expected model', { text: 'hi', expected: { providerId: 'prov' } }],
    ['an empty model id', { text: 'hi', expected: { providerId: 'prov', modelId: '' } }],
    ['extra fields', { text: 'hi', expected: DEFAULT, model: 'other' }],
    ['extra model fields', { text: 'hi', expected: { ...DEFAULT, location: 'local' } }],
    ['no payload', undefined],
  ])('rejects %s', async (_name, payload) => {
    await expect(ipc.call('newtab:ask-ai', SENDERS.newtab, payload)).resolves.toMatchObject(invalid)
    expect(showChat).not.toHaveBeenCalled()
    expect(texts(SENDERS.chrome)).toEqual([])
  })

  it('accepts a question of exactly the input limit', async () => {
    const text = 'y'.repeat(CHAT_LIMITS.maxInputLength)
    await expect(ask(SENDERS.newtab, text)).resolves.toMatchObject(ok({ outcome: 'sent' }))
  })

  it('refuses every other surface: web content, the browser UI and other internal pages', async () => {
    for (const sender of NOT_NEWTAB) {
      await expect(ask(sender, 'injected')).resolves.toMatchObject(forbidden)
      await expect(ipc.call('newtab:get-ai-status', sender)).resolves.toMatchObject(forbidden)
    }
    // SENDERS.unknown resolves to no surface, as a web page (it has no bridge either).
    expect(NOT_NEWTAB).toContain(SENDERS.unknown)
    expect(showChat).not.toHaveBeenCalled()
    expect(texts(SENDERS.chrome)).toEqual([])
    expect(texts(OTHER_CHROME)).toEqual([])
  })

  it('refuses other surfaces by the contract alone, even if main took them for new-tab pages', async () => {
    for (const sender of NOT_NEWTAB) places.set(sender, place(SENDERS.chrome))
    for (const sender of NOT_NEWTAB) {
      await expect(ask(sender, 'injected')).resolves.toMatchObject(forbidden)
      await expect(ipc.call('newtab:get-ai-status', sender)).resolves.toMatchObject(forbidden)
    }
    expect(showChat).not.toHaveBeenCalled()
    expect(texts(SENDERS.chrome)).toEqual([])
  })

  it('refuses a new-tab page main does not place as the active tab of a focused window', async () => {
    const cases: (TabPlace | undefined)[] = [
      undefined,
      place(SENDERS.chrome, { active: false }),
      place(SENDERS.chrome, { windowFocused: false }),
      place(SENDERS.chrome, { isNewTab: false }),
      // A tab whose window has no browser UI (no chat).
      place(12345),
    ]
    for (const where of cases) {
      if (where === undefined) places.delete(SENDERS.newtab)
      else places.set(SENDERS.newtab, where)
      await expect(ask(SENDERS.newtab, 'hello')).resolves.toMatchObject(forbidden)
    }
    expect(showChat).not.toHaveBeenCalled()
    expect(texts(SENDERS.chrome)).toEqual([])
    expect(provider.requests).toHaveLength(0)
  })
})

describe("the new-tab page's AI status", () => {
  it("names the window's model without contacting a provider", async () => {
    await expect(ipc.call('newtab:get-ai-status', SENDERS.newtab)).resolves.toEqual(
      ok(status(DEFAULT_MODEL)),
    )
    expect(provider.listCalls()).toBe(0)
    expect(provider.requests).toHaveLength(0)
  })

  it('says when no model or no provider is set up', async () => {
    registry.set([provider], null)
    await expect(ipc.call('newtab:get-ai-status', SENDERS.newtab)).resolves.toEqual(
      ok(status(null)),
    )
    registry.set([], null)
    await expect(ipc.call('newtab:get-ai-status', SENDERS.newtab)).resolves.toEqual(
      ok(status(null, false)),
    )
  })

  it('refuses a payload, and a page main does not place on the new-tab page', async () => {
    await expect(
      ipc.call('newtab:get-ai-status', SENDERS.newtab, { text: 'x' }),
    ).resolves.toMatchObject(invalid)
    places.set(SENDERS.newtab, place(SENDERS.chrome, { isNewTab: false }))
    await expect(ipc.call('newtab:get-ai-status', SENDERS.newtab)).resolves.toMatchObject(forbidden)
  })
})
