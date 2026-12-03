import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatSnapshot, PageActionResult } from '@shared/ipc/contract'
import type { ChatSession } from '../../ai/chat/chat-session'
import { createPageActions, type WindowTab } from '../../ai/page/page-actions'
import type { ReadableTab } from '../../ai/page/page-reader'
import type { PageAttachmentInput } from '../../ai/page/page-text'
import { createChatService, type ChatService } from '../../ai/chat/chat-service'
import { RESEARCH_SYSTEM_PROMPT } from '../../ai/research/research-request'
import { chunked, createFakeProvider } from '../../ai/testing/fake-provider'
import { createFakeModelListing, createFakeModelRegistry } from '../../ai/testing/fake-registry'
import { testLogger } from '../../storage/testing'
import { CHAT_RESEARCH_INTERVAL_MS, registerChatHandlers } from './chat'
import {
  createTestRouter,
  forbidden,
  invalid,
  OTHER_CHROME,
  SENDERS,
  type TestRouter,
} from './test-router'

let ipc: TestRouter
let service: ChatService
const openLink = vi.fn<(uiId: number, url: string) => boolean>(() => true)
const openSettings = vi.fn()
const copyText = vi.fn()
const switchTab = vi.fn<(uiId: number, tabId: number) => boolean>(() => true)
const states: [number, ChatSnapshot][] = []
const clock = { value: 1_000_000 }
/** Pages main "read": attach puts this one on the session, as the real reader would. */
const PAGE: PageAttachmentInput = {
  kind: 'page',
  tabId: 1,
  contentsId: 11,
  document: 1,
  url: 'https://page.example/',
  title: 'Page',
  text: 'Page text',
  truncated: false,
}
const pageCurrent = { value: true }
const attach = vi.fn((_uiId: number, session: ChatSession): Promise<PageActionResult> => {
  session.attach(PAGE)
  return Promise.resolve({ outcome: 'attached', reason: null })
})
const summarize = vi.fn((): Promise<PageActionResult> =>
  Promise.resolve({ outcome: 'unsupported', reason: 'internal' }),
)

/**
 * Each window's tabs (P3-2): the sender has a web page (1), Settings (2) and an unloaded page
 * (3); the other window has a web page (9). Reads and loads are recorded by tab id.
 */
const WINDOW_TABS: ReadonlyMap<number, readonly WindowTab[]> = new Map([
  [
    SENDERS.chrome,
    [
      {
        tabId: 1,
        title: 'One',
        url: 'https://one.example/a?q=secret',
        failed: false,
        unloaded: false,
        active: true,
      },
      {
        tabId: 2,
        title: 'Settings',
        url: 'dainamo://settings/',
        failed: false,
        unloaded: false,
        active: false,
      },
      {
        tabId: 3,
        title: 'Three',
        url: 'https://three.example/',
        failed: false,
        unloaded: true,
        active: false,
      },
    ],
  ],
  [
    OTHER_CHROME,
    [
      {
        tabId: 9,
        title: 'Other',
        url: 'https://other.example/',
        failed: false,
        unloaded: false,
        active: true,
      },
    ],
  ],
])
const reads: number[] = []
const loads: number[] = []
const readable = (tab: WindowTab): ReadableTab => ({
  tabId: tab.tabId,
  contentsId: tab.tabId + 100,
  document: 1,
  url: tab.url,
  title: tab.title,
  failed: tab.failed,
  run: () => {
    reads.push(tab.tabId)
    return Promise.resolve({
      kind: 'text',
      text: `Text of ${tab.title}`,
      truncated: false,
      url: tab.url,
    })
  },
  current: () => ({ contentsId: tab.tabId + 100, document: 1, url: tab.url }),
})
const loaded = new Set<number>()
const tabActions = (() => {
  const actions = createPageActions({
    session: () => undefined,
    activeTab: () => undefined,
    tabOf: () => undefined,
    openSidebar: () => undefined,
    focus: () => undefined,
    notify: () => undefined,
    language: () => 'English',
    windowTabs: (uiId) =>
      (WINDOW_TABS.get(uiId) ?? []).map((tab) => ({
        ...tab,
        unloaded: tab.unloaded && !loaded.has(tab.tabId),
      })),
    tabById: (uiId, tabId) => {
      const tab = WINDOW_TABS.get(uiId)?.find((candidate) => candidate.tabId === tabId)
      if (tab === undefined || (tab.unloaded && !loaded.has(tabId))) return undefined
      return readable(tab)
    },
    loadTab: (uiId, tabId) => {
      const tab = WINDOW_TABS.get(uiId)?.find((candidate) => candidate.tabId === tabId)
      if (tab?.unloaded !== true) return Promise.resolve(false)
      loads.push(tabId)
      loaded.add(tabId)
      return Promise.resolve(true)
    },
    log: testLogger(),
  })
  return {
    listTabs: (uiId: number, session: ChatSession) => actions.listTabs(uiId, session),
    attachTabs: (uiId: number, session: ChatSession, tabIds: readonly number[], load: boolean) =>
      actions.attachTabs(uiId, session, tabIds, load),
    attachTabList: (uiId: number, session: ChatSession) => actions.attachTabList(uiId, session),
  }
})()

beforeEach(() => {
  vi.clearAllMocks()
  states.length = 0
  pageCurrent.value = true
  reads.length = 0
  loads.length = 0
  loaded.clear()
  const provider = createFakeProvider({
    id: 'prov',
    displayName: 'Prov',
    location: 'local',
    models: [{ id: 'm1', displayName: 'One' }],
    respond: (request) => {
      const first = request.messages[0]?.content[0]
      // A research request (P3-3) is answered with citations of both pages, and one too many.
      return first?.kind === 'text' && first.text === RESEARCH_SYSTEM_PROMPT
        ? chunked('Both say so [1] [2], not [3].', 50, 0)
        : chunked('answer', 50, 0)
    },
  })
  const registry = createFakeModelRegistry([provider], { providerId: 'prov', modelId: 'dflt' })
  service = createChatService({
    registry,
    listing: createFakeModelListing(registry),
    isWindow: (uiId) => uiId === SENDERS.chrome || uiId === OTHER_CHROME,
    isPrivate: () => false,
    emitState: (uiId, snapshot) => states.push([uiId, snapshot]),
    emitDelta: () => undefined,
    log: testLogger(),
    page: {
      isCurrent: () => pageCurrent.value,
      originOf: () => null,
      consented: () => false,
      remember: () => undefined,
    },
  })
  ipc = createTestRouter()
  registerChatHandlers(ipc.router, {
    service,
    openLink,
    openSettings,
    copyText,
    switchTab,
    now: () => clock.value,
    pageActions: { attach, summarize, ...tabActions },
  })
})

afterEach(() => {
  service.dispose()
})

const ok = (value: unknown) => ({ ok: true, value })

async function stateOf(sender: number): Promise<ChatSnapshot> {
  const result = (await ipc.call('chat:get-state', sender)) as { ok: true; value: ChatSnapshot }
  return result.value
}

/** Attaches the sender window's two web pages (tabs 1 and 3; 3 loads first, once). */
async function attachPages(conversationId: string): Promise<void> {
  await ipc.call('chat:attach-tabs', SENDERS.chrome, { conversationId, tabIds: [1], load: false })
  await ipc.call('chat:attach-tabs', SENDERS.chrome, {
    conversationId,
    tabIds: [3],
    load: !loaded.has(3),
  })
}

const ALL_SENDERS = [...Object.values(SENDERS), OTHER_CHROME]
const URL_SENDERS = ALL_SENDERS.filter((id) => id !== SENDERS.chrome && id !== OTHER_CHROME)

describe('chat IPC handlers', () => {
  it('chats in the sender window', async () => {
    const initial = await stateOf(SENDERS.chrome)
    expect(initial).toMatchObject({
      messages: [],
      streaming: false,
      model: { providerId: 'prov', modelId: 'dflt' },
    })
    const conversationId = initial.conversationId
    await expect(
      ipc.call('chat:send', SENDERS.chrome, { conversationId, text: 'hello' }),
    ).resolves.toEqual(ok({ outcome: 'sent' }))
    await vi.waitFor(async () => {
      expect((await stateOf(SENDERS.chrome)).streaming).toBe(false)
    })
    expect((await stateOf(SENDERS.chrome)).messages.map((message) => message.text)).toEqual([
      'hello',
      'answer',
    ])
    // Events went to the sender's window only.
    expect(new Set(states.map(([uiId]) => uiId))).toEqual(new Set([SENDERS.chrome]))
    await expect(ipc.call('chat:regenerate', SENDERS.chrome, { conversationId })).resolves.toEqual(
      ok({ outcome: 'sent' }),
    )
    await expect(ipc.call('chat:stop', SENDERS.chrome, { conversationId })).resolves.toEqual(
      ok(undefined),
    )
    const fresh = (await ipc.call('chat:new', SENDERS.chrome)) as { value: ChatSnapshot }
    expect(fresh.value.conversationId).not.toBe(conversationId)
    expect(fresh.value.messages).toEqual([])
    // The replaced conversation is gone.
    await expect(
      ipc.call('chat:send', SENDERS.chrome, { conversationId, text: 'again' }),
    ).resolves.toMatchObject(forbidden)
  })

  it("refuses another window's conversation", async () => {
    const mine = await stateOf(SENDERS.chrome)
    const theirs = await stateOf(OTHER_CHROME)
    expect(theirs.conversationId).not.toBe(mine.conversationId)
    for (const [channel, payload] of [
      ['chat:send', { conversationId: theirs.conversationId, text: 'hijack' }],
      ['chat:stop', { conversationId: theirs.conversationId }],
      ['chat:regenerate', { conversationId: theirs.conversationId }],
      [
        'chat:select-model',
        { conversationId: theirs.conversationId, providerId: 'prov', modelId: 'dflt' },
      ],
    ] as const) {
      await expect(ipc.call(channel, SENDERS.chrome, payload)).resolves.toMatchObject(forbidden)
    }
    expect((await stateOf(OTHER_CHROME)).messages).toEqual([])
  })

  it('lists models, and accepts only a listed one (or the default)', async () => {
    const { conversationId } = await stateOf(SENDERS.chrome)
    const choose = (modelId: string) =>
      ipc.call('chat:select-model', SENDERS.chrome, { conversationId, providerId: 'prov', modelId })
    await expect(choose('m1')).resolves.toMatchObject(invalid)
    await expect(choose('dflt')).resolves.toMatchObject({ ok: true })
    await expect(ipc.call('chat:list-models', SENDERS.chrome)).resolves.toEqual(
      ok({
        models: [
          {
            providerId: 'prov',
            modelId: 'm1',
            providerName: 'Prov',
            modelName: 'One',
            location: 'local',
          },
        ],
        failed: [],
      }),
    )
    await expect(choose('m1')).resolves.toMatchObject({
      ok: true,
      value: { model: { modelId: 'm1', modelName: 'One' } },
    })
    await expect(
      ipc.call('chat:select-model', SENDERS.chrome, {
        conversationId,
        providerId: 'other',
        modelId: 'm1',
      }),
    ).resolves.toMatchObject(invalid)
  })

  it('opens only http(s) links, in the sender window', async () => {
    await expect(
      ipc.call('chat:open-link', SENDERS.chrome, { url: 'https://example.com/a?b=1' }),
    ).resolves.toEqual(ok(undefined))
    expect(openLink).toHaveBeenCalledWith(SENDERS.chrome, 'https://example.com/a?b=1')
    for (const url of [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      ' javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'dainamo://settings/',
      'about:blank',
      '//evil.example/',
      'https://bank.example@evil.example/',
      'http://exa\u202Emple.com/',
      'https://',
      'https://exam ple.com/',
    ]) {
      await expect(ipc.call('chat:open-link', SENDERS.chrome, { url })).resolves.toMatchObject(
        invalid,
      )
    }
    expect(openLink).toHaveBeenCalledTimes(1)
    openLink.mockReturnValueOnce(false)
    await expect(
      ipc.call('chat:open-link', SENDERS.chrome, { url: 'https://example.com/' }),
    ).resolves.toMatchObject(forbidden)
  })

  it('opens the model settings and copies text', async () => {
    await expect(ipc.call('chat:open-settings', SENDERS.chrome)).resolves.toEqual(ok(undefined))
    expect(openSettings).toHaveBeenCalledWith(SENDERS.chrome)
    await expect(ipc.call('chat:copy-text', SENDERS.chrome, { text: 'x' })).resolves.toEqual(
      ok(undefined),
    )
    expect(copyText).toHaveBeenCalledWith('x')
  })

  it.each([
    ['chat:send', { conversationId: 'not-a-uuid', text: 'x' }],
    ['chat:send', { conversationId: '00000000-0000-4000-8000-000000000001' }],
    ['chat:send', { conversationId: '00000000-0000-4000-8000-000000000001', text: '' }],
    [
      'chat:send',
      { conversationId: '00000000-0000-4000-8000-000000000001', text: 'x'.repeat(16_001) },
    ],
    ['chat:send', { conversationId: '00000000-0000-4000-8000-000000000001', text: 'x', more: 1 }],
    ['chat:stop', {}],
    ['chat:regenerate', { conversationId: 5 }],
    ['chat:select-model', { conversationId: '00000000-0000-4000-8000-000000000001' }],
    ['chat:open-link', { url: '' }],
    ['chat:open-link', { url: `https://e.test/${'a'.repeat(2100)}` }],
    ['chat:open-link', 'https://e.test/'],
    ['chat:copy-text', { text: '' }],
    ['chat:copy-text', { text: 'x'.repeat(40_000) }],
  ])('rejects malformed %s payloads', async (channel, payload) => {
    await expect(ipc.call(channel, SENDERS.chrome, payload)).resolves.toMatchObject(invalid)
  })

  it('attaches the page of the sender window, and sends it only while it is current', async () => {
    const { conversationId } = await stateOf(SENDERS.chrome)
    await expect(ipc.call('chat:attach-page', SENDERS.chrome, { conversationId })).resolves.toEqual(
      ok({ outcome: 'attached', reason: null }),
    )
    expect(attach).toHaveBeenCalledWith(SENDERS.chrome, expect.anything())
    const [attachment] = (await stateOf(SENDERS.chrome)).attachments
    expect(attachment).toMatchObject({ kind: 'page', title: 'Page', text: 'Page text' })
    const attachmentIds = [attachment?.id ?? 0]
    pageCurrent.value = false
    await expect(
      ipc.call('chat:send', SENDERS.chrome, { conversationId, text: 'q', attachmentIds }),
    ).resolves.toEqual(ok({ outcome: 'page-changed' }))
    pageCurrent.value = true
    await expect(
      ipc.call('chat:send', SENDERS.chrome, { conversationId, text: 'q', attachmentIds }),
    ).resolves.toEqual(ok({ outcome: 'sent' }))
    await vi.waitFor(async () => {
      expect((await stateOf(SENDERS.chrome)).streaming).toBe(false)
    })
    expect((await stateOf(SENDERS.chrome)).messages[0]?.attachments[0]).toMatchObject({
      title: 'Page',
    })
    await expect(
      ipc.call('chat:summarize-page', SENDERS.chrome, { conversationId }),
    ).resolves.toEqual(ok({ outcome: 'unsupported', reason: 'internal' }))
  })

  it('lists and attaches only the sender window’s tabs; unloaded ones load only on request', async () => {
    const { conversationId } = await stateOf(SENDERS.chrome)
    const listed = (await ipc.call('chat:list-tabs', SENDERS.chrome, { conversationId })) as {
      value: { tabs: { tabId: number; reason: string | null; unloaded: boolean }[] }
    }
    expect(
      listed.value.tabs.map(({ tabId, reason, unloaded }) => [tabId, reason, unloaded]),
    ).toEqual([
      [1, null, false],
      [2, 'internal', false],
      [3, null, true],
    ])
    expect(reads).toEqual([])
    // Another window's tab id is not found here, and nothing is read for it.
    await expect(
      ipc.call('chat:attach-tabs', SENDERS.chrome, {
        conversationId,
        tabIds: [9, 2, 3],
        load: false,
      }),
    ).resolves.toEqual(
      ok({
        results: [
          { tabId: 9, outcome: 'missing', reason: null },
          { tabId: 2, outcome: 'unsupported', reason: 'internal' },
          { tabId: 3, outcome: 'unloaded', reason: null },
        ],
      }),
    )
    expect(reads).toEqual([])
    expect(loads).toEqual([])
    await expect(
      ipc.call('chat:attach-tabs', SENDERS.chrome, { conversationId, tabIds: [1], load: false }),
    ).resolves.toEqual(ok({ results: [{ tabId: 1, outcome: 'attached', reason: null }] }))
    // "Load and attach": loaded, then read.
    await expect(
      ipc.call('chat:attach-tabs', SENDERS.chrome, { conversationId, tabIds: [3], load: true }),
    ).resolves.toEqual(ok({ results: [{ tabId: 3, outcome: 'attached', reason: null }] }))
    expect(loads).toEqual([3])
    expect(reads).toEqual([1, 3])
    const { attachments } = await stateOf(SENDERS.chrome)
    expect(attachments.map((item) => (item.kind === 'tab-list' ? null : item.tabId))).toEqual([
      1, 3,
    ])
    // The other window's chat got nothing.
    expect((await stateOf(OTHER_CHROME)).attachments).toEqual([])
    await expect(
      ipc.call('chat:send', SENDERS.chrome, {
        conversationId,
        text: 'Compare them',
        attachmentIds: attachments.map((item) => item.id),
      }),
    ).resolves.toEqual(ok({ outcome: 'sent' }))
    expect((await stateOf(SENDERS.chrome)).messages[0]?.attachments).toHaveLength(2)
  })

  it('attaches the window’s tab list with stripped addresses, never another window’s', async () => {
    const { conversationId } = await stateOf(SENDERS.chrome)
    await expect(
      ipc.call('chat:attach-tab-list', SENDERS.chrome, { conversationId }),
    ).resolves.toEqual(ok({ outcome: 'attached' }))
    const [list] = (await stateOf(SENDERS.chrome)).attachments
    expect(list).toMatchObject({
      kind: 'tab-list',
      tabs: [
        { title: 'One', address: 'one.example/a' },
        { title: 'Settings', address: 'dainamo://settings' },
        { title: 'Three', address: 'three.example' },
      ],
      leftOut: 0,
    })
    expect(JSON.stringify(list)).not.toContain('secret')
    expect(JSON.stringify(list)).not.toContain('other.example')
    expect(reads).toEqual([])
  })

  it('removes an attachment, and confirms or cancels a pending send', async () => {
    // A remote provider: page text needs a confirmation.
    const remote = createFakeProvider({
      id: 'cloud',
      displayName: 'Cloud',
      location: 'remote',
      models: [{ id: 'c1', displayName: 'C' }],
      respond: () => chunked('answer', 50, 0),
    })
    const registry = createFakeModelRegistry([remote], { providerId: 'cloud', modelId: 'c1' })
    const remoteService = createChatService({
      registry,
      listing: createFakeModelListing(registry),
      isWindow: (uiId) => uiId === SENDERS.chrome,
      isPrivate: () => false,
      emitState: () => undefined,
      emitDelta: () => undefined,
      log: testLogger(),
      page: {
        isCurrent: () => true,
        originOf: () => 'https://cloud.example',
        consented: () => false,
        remember: () => undefined,
      },
    })
    const router = createTestRouter()
    registerChatHandlers(router.router, {
      service: remoteService,
      openLink,
      openSettings,
      copyText,
      switchTab,
      pageActions: { attach, summarize, ...tabActions },
    })
    const state = async () =>
      ((await router.call('chat:get-state', SENDERS.chrome)) as { value: ChatSnapshot }).value
    const { conversationId } = await state()
    await router.call('chat:attach-page', SENDERS.chrome, { conversationId })
    const first = (await state()).attachments[0]?.id ?? 0
    await expect(
      router.call('chat:remove-attachment', SENDERS.chrome, {
        conversationId,
        attachmentId: first,
      }),
    ).resolves.toEqual(ok(undefined))
    expect((await state()).attachments).toEqual([])
    await router.call('chat:attach-page', SENDERS.chrome, { conversationId })
    const attachmentIds = [(await state()).attachments[0]?.id ?? 0]
    await expect(
      router.call('chat:send', SENDERS.chrome, { conversationId, text: 'q', attachmentIds }),
    ).resolves.toEqual(ok({ outcome: 'needs-confirmation' }))
    const confirmationId = (await state()).confirmation?.id ?? 0
    expect((await state()).confirmation).toMatchObject({ providerName: 'Cloud', content: 'page' })
    await expect(
      router.call('chat:cancel-send', SENDERS.chrome, { conversationId, confirmationId }),
    ).resolves.toEqual(ok(undefined))
    expect(remote.requests).toEqual([])
    await router.call('chat:send', SENDERS.chrome, { conversationId, text: 'q', attachmentIds })
    const again = (await state()).confirmation?.id ?? 0
    await expect(
      router.call('chat:confirm-send', SENDERS.chrome, {
        conversationId,
        confirmationId: again,
        remember: false,
      }),
    ).resolves.toEqual(ok({ outcome: 'sent' }))
    await vi.waitFor(() => {
      expect(remote.requests).toHaveLength(1)
    })
    remoteService.dispose()
  })

  it.each([
    [
      'chat:send',
      { conversationId: '00000000-0000-4000-8000-000000000001', text: 'x', attachmentIds: [0] },
    ],
    [
      'chat:send',
      { conversationId: '00000000-0000-4000-8000-000000000001', text: 'x', attachmentIds: ['1'] },
    ],
    [
      'chat:send',
      {
        conversationId: '00000000-0000-4000-8000-000000000001',
        text: 'x',
        attachmentIds: Array.from({ length: 11 }, (_, index) => index + 1),
      },
    ],
    [
      'chat:send',
      { conversationId: '00000000-0000-4000-8000-000000000001', text: 'x', attachmentId: 1 },
    ],
    ['chat:list-tabs', {}],
    ['chat:attach-tabs', { conversationId: '00000000-0000-4000-8000-000000000001', tabIds: [] }],
    [
      'chat:attach-tabs',
      { conversationId: '00000000-0000-4000-8000-000000000001', tabIds: [1], load: 'yes' },
    ],
    [
      'chat:attach-tabs',
      { conversationId: '00000000-0000-4000-8000-000000000001', tabIds: [0], load: false },
    ],
    // "Load and attach" is one click for one tab.
    [
      'chat:attach-tabs',
      { conversationId: '00000000-0000-4000-8000-000000000001', tabIds: [1, 3], load: true },
    ],
    [
      'chat:attach-tabs',
      {
        conversationId: '00000000-0000-4000-8000-000000000001',
        tabIds: [1, 2, 3, 4, 5, 6, 7, 8, 9],
        load: false,
      },
    ],
    [
      'chat:attach-tabs',
      {
        conversationId: '00000000-0000-4000-8000-000000000001',
        tabIds: [1],
        load: false,
        text: 'page text',
      },
    ],
    [
      'chat:attach-tab-list',
      { conversationId: '00000000-0000-4000-8000-000000000001', tabs: ['x'] },
    ],
    ['chat:attach-page', {}],
    ['chat:attach-page', { conversationId: 'x' }],
    [
      'chat:attach-page',
      { conversationId: '00000000-0000-4000-8000-000000000001', url: 'https://e.test/' },
    ],
    [
      'chat:summarize-page',
      { conversationId: '00000000-0000-4000-8000-000000000001', text: 'page text' },
    ],
    ['chat:remove-attachment', { conversationId: '00000000-0000-4000-8000-000000000001' }],
    [
      'chat:confirm-send',
      { conversationId: '00000000-0000-4000-8000-000000000001', confirmationId: 1 },
    ],
    [
      'chat:confirm-send',
      {
        conversationId: '00000000-0000-4000-8000-000000000001',
        confirmationId: -1,
        remember: true,
      },
    ],
    [
      'chat:cancel-send',
      { conversationId: '00000000-0000-4000-8000-000000000001', confirmationId: 1.5 },
    ],
  ])('rejects malformed page %s payloads', async (channel, payload) => {
    await expect(ipc.call(channel, SENDERS.chrome, payload)).resolves.toMatchObject(invalid)
    expect(attach).not.toHaveBeenCalled()
    expect(summarize).not.toHaveBeenCalled()
  })

  it("never reads a page for another window's conversation", async () => {
    const theirs = await stateOf(OTHER_CHROME)
    for (const channel of [
      'chat:attach-page',
      'chat:summarize-page',
      'chat:list-tabs',
      'chat:attach-tab-list',
    ] as const) {
      await expect(
        ipc.call(channel, SENDERS.chrome, { conversationId: theirs.conversationId }),
      ).resolves.toMatchObject(forbidden)
    }
    // Their unloaded tab is not loaded either (P3-2).
    for (const tabIds of [[3], [9]]) {
      await expect(
        ipc.call('chat:attach-tabs', SENDERS.chrome, {
          conversationId: theirs.conversationId,
          tabIds,
          load: true,
        }),
      ).resolves.toMatchObject(forbidden)
    }
    expect(attach).not.toHaveBeenCalled()
    expect(summarize).not.toHaveBeenCalled()
    expect(reads).toEqual([])
    expect(loads).toEqual([])
    expect((await stateOf(OTHER_CHROME)).attachments).toEqual([])
  })

  it('researches two or more attached pages, at most once a second per window', async () => {
    const { conversationId } = await stateOf(SENDERS.chrome)
    const research = (text: string, attachmentIds: number[]) =>
      ipc.call('chat:research', SENDERS.chrome, { conversationId, text, attachmentIds })
    await attachPages(conversationId)
    const ids = (await stateOf(SENDERS.chrome)).attachments.map((chip) => chip.id)
    expect(ids).toHaveLength(2)
    // A refusal does not use up the second: only a run that starts does.
    await expect(research('Q', [ids[0] ?? 0, 999])).resolves.toEqual(
      ok({ outcome: 'page-changed' }),
    )
    // Bounded by the contract: two to eight attachments, a question.
    for (const payload of [
      { conversationId, text: 'Q', attachmentIds: [ids[0]] },
      { conversationId, text: 'Q', attachmentIds: Array.from({ length: 9 }, (_, i) => i + 1) },
      { conversationId, text: '', attachmentIds: ids },
      { conversationId, text: 'Q', attachmentIds: ids, url: 'https://evil.example/' },
    ]) {
      await expect(ipc.call('chat:research', SENDERS.chrome, payload)).resolves.toMatchObject(
        invalid,
      )
    }
    await expect(research(' ', ids)).resolves.toMatchObject(invalid)
    await expect(research('Q', ids)).resolves.toEqual(ok({ outcome: 'sent' }))
    await vi.waitFor(async () => {
      expect((await stateOf(SENDERS.chrome)).streaming).toBe(false)
    })
    const answer = (await stateOf(SENDERS.chrome)).messages.at(-1)
    expect(answer?.research).toMatchObject({ citations: [1, 2], invalid: 1 })
    // Within a second of the last start: refused, nothing sent.
    await attachPages(conversationId)
    const again = (await stateOf(SENDERS.chrome)).attachments.map((chip) => chip.id)
    await expect(research('Q2', again)).resolves.toEqual(ok({ outcome: 'too-soon' }))
    // Answering a research question again is research too: the same limit.
    await expect(ipc.call('chat:regenerate', SENDERS.chrome, { conversationId })).resolves.toEqual(
      ok({ outcome: 'too-soon' }),
    )
    clock.value += CHAT_RESEARCH_INTERVAL_MS
    await expect(ipc.call('chat:regenerate', SENDERS.chrome, { conversationId })).resolves.toEqual(
      ok({ outcome: 'sent' }),
    )
    await vi.waitFor(async () => {
      expect((await stateOf(SENDERS.chrome)).streaming).toBe(false)
    })
    await expect(ipc.call('chat:regenerate', SENDERS.chrome, { conversationId })).resolves.toEqual(
      ok({ outcome: 'too-soon' }),
    )
    clock.value += CHAT_RESEARCH_INTERVAL_MS
    // Not pages only: a tab list with them is refused.
    await ipc.call('chat:attach-tab-list', SENDERS.chrome, { conversationId })
    const mixed = (await stateOf(SENDERS.chrome)).attachments.map((chip) => chip.id)
    await expect(research('Q3', mixed)).resolves.toMatchObject(invalid)
  })

  it('opens a citation by number only: the tab while current, else offers the address', async () => {
    const { conversationId } = await stateOf(SENDERS.chrome)
    await attachPages(conversationId)
    const ids = (await stateOf(SENDERS.chrome)).attachments.map((chip) => chip.id)
    await ipc.call('chat:research', SENDERS.chrome, {
      conversationId,
      text: 'Q',
      attachmentIds: ids,
    })
    await vi.waitFor(async () => {
      expect((await stateOf(SENDERS.chrome)).streaming).toBe(false)
    })
    const messageId = (await stateOf(SENDERS.chrome)).messages.at(-1)?.id ?? 0
    const cite = (source: number, sender: number = SENDERS.chrome, id = conversationId) =>
      ipc.call('chat:open-citation', sender, { conversationId: id, messageId, source })
    await expect(cite(2)).resolves.toEqual(ok({ outcome: 'switched' }))
    expect(switchTab).toHaveBeenCalledWith(SENDERS.chrome, 3)
    // Out of range, not a number, or a question's id: refused.
    await expect(cite(3)).resolves.toMatchObject(invalid)
    await expect(cite(0)).resolves.toMatchObject(invalid)
    await expect(cite(9)).resolves.toMatchObject(invalid)
    await expect(
      ipc.call('chat:open-citation', SENDERS.chrome, {
        conversationId,
        messageId: messageId - 1,
        source: 1,
      }),
    ).resolves.toMatchObject(invalid)
    // A URL is never taken from the browser UI.
    await expect(
      ipc.call('chat:open-citation', SENDERS.chrome, {
        conversationId,
        messageId,
        source: 1,
        url: 'https://evil.example/',
      }),
    ).resolves.toMatchObject(invalid)
    await expect(
      ipc.call('chat:open-source', SENDERS.chrome, {
        conversationId,
        messageId,
        source: 1,
        url: 'https://evil.example/',
      }),
    ).resolves.toMatchObject(invalid)
    // The page moved on: no switch, the attached page's title and host instead.
    pageCurrent.value = false
    switchTab.mockClear()
    await expect(cite(1)).resolves.toEqual(
      ok({ outcome: 'moved-on', title: 'One', host: 'one.example' }),
    )
    expect(switchTab).not.toHaveBeenCalled()
    const open = (source: number) =>
      ipc.call('chat:open-source', SENDERS.chrome, { conversationId, messageId, source })
    await expect(open(1)).resolves.toEqual(ok({ outcome: 'opened' }))
    // The attached address, from main's record (the chips strip the query, the source keeps it).
    expect(openLink).toHaveBeenCalledWith(SENDERS.chrome, 'https://one.example/a?q=secret')
    await expect(open(2)).resolves.toEqual(ok({ outcome: 'too-soon' }))
    await expect(open(5)).resolves.toMatchObject(invalid)
    // Another window can do neither with this conversation.
    const theirs = await stateOf(OTHER_CHROME)
    await expect(cite(1, OTHER_CHROME)).resolves.toMatchObject(forbidden)
    await expect(cite(1, SENDERS.chrome, theirs.conversationId)).resolves.toMatchObject(forbidden)
    await expect(
      ipc.call('chat:open-source', OTHER_CHROME, { conversationId, messageId, source: 1 }),
    ).resolves.toMatchObject(forbidden)
    expect(openLink).toHaveBeenCalledTimes(1)
  })

  it('rejects a blank message', async () => {
    const { conversationId } = await stateOf(SENDERS.chrome)
    await expect(
      ipc.call('chat:send', SENDERS.chrome, { conversationId, text: ' \n\t ' }),
    ).resolves.toMatchObject(invalid)
  })

  it('refuses every surface but the browser UI', async () => {
    const { conversationId } = await stateOf(SENDERS.chrome)
    for (const sender of URL_SENDERS) {
      for (const [channel, payload] of [
        ['chat:get-state', undefined],
        ['chat:send', { conversationId, text: 'x' }],
        ['chat:stop', { conversationId }],
        ['chat:regenerate', { conversationId }],
        ['chat:new', undefined],
        ['chat:list-models', undefined],
        ['chat:select-model', { conversationId, providerId: 'prov', modelId: 'dflt' }],
        ['chat:open-link', { url: 'https://example.com/' }],
        ['chat:open-settings', undefined],
        ['chat:copy-text', { text: 'x' }],
        ['chat:attach-page', { conversationId }],
        ['chat:summarize-page', { conversationId }],
        ['chat:list-tabs', { conversationId }],
        ['chat:attach-tabs', { conversationId, tabIds: [1], load: true }],
        ['chat:attach-tab-list', { conversationId }],
        ['chat:remove-attachment', { conversationId, attachmentId: 1 }],
        ['chat:confirm-send', { conversationId, confirmationId: 1, remember: true }],
        ['chat:cancel-send', { conversationId, confirmationId: 1 }],
        ['chat:research', { conversationId, text: 'x', attachmentIds: [1, 2] }],
        ['chat:open-citation', { conversationId, messageId: 1, source: 1 }],
        ['chat:open-source', { conversationId, messageId: 1, source: 1 }],
      ] as const) {
        const args = payload === undefined ? [] : [payload]
        await expect(ipc.call(channel, sender, ...args)).resolves.toMatchObject(forbidden)
      }
    }
    expect(openLink).not.toHaveBeenCalled()
    expect(openSettings).not.toHaveBeenCalled()
    expect(copyText).not.toHaveBeenCalled()
    // Web content (an unknown sender, with no surface) and internal pages never read a page.
    expect(attach).not.toHaveBeenCalled()
    expect(summarize).not.toHaveBeenCalled()
    expect(reads).toEqual([])
    expect(loads).toEqual([])
    expect((await stateOf(SENDERS.chrome)).messages).toEqual([])
  })
})
