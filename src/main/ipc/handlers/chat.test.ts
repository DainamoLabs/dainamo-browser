import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatSnapshot, PageActionResult } from '@shared/ipc/contract'
import type { ChatSession } from '../../ai/chat/chat-session'
import type { PageAttachmentInput } from '../../ai/page/page-text'
import { createChatService, type ChatService } from '../../ai/chat/chat-service'
import { chunked, createFakeProvider } from '../../ai/testing/fake-provider'
import { createFakeModelListing, createFakeModelRegistry } from '../../ai/testing/fake-registry'
import { testLogger } from '../../storage/testing'
import { registerChatHandlers } from './chat'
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
const states: [number, ChatSnapshot][] = []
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

beforeEach(() => {
  vi.clearAllMocks()
  states.length = 0
  pageCurrent.value = true
  const provider = createFakeProvider({
    id: 'prov',
    displayName: 'Prov',
    location: 'local',
    models: [{ id: 'm1', displayName: 'One' }],
    respond: () => chunked('answer', 50, 0),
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
    pageActions: { attach, summarize },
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
    const attachment = (await stateOf(SENDERS.chrome)).attachment
    expect(attachment).toMatchObject({ kind: 'page', title: 'Page', text: 'Page text' })
    const attachmentId = attachment?.id ?? 0
    pageCurrent.value = false
    await expect(
      ipc.call('chat:send', SENDERS.chrome, { conversationId, text: 'q', attachmentId }),
    ).resolves.toEqual(ok({ outcome: 'page-changed' }))
    pageCurrent.value = true
    await expect(
      ipc.call('chat:send', SENDERS.chrome, { conversationId, text: 'q', attachmentId }),
    ).resolves.toEqual(ok({ outcome: 'sent' }))
    await vi.waitFor(async () => {
      expect((await stateOf(SENDERS.chrome)).streaming).toBe(false)
    })
    expect((await stateOf(SENDERS.chrome)).messages[0]?.attachment).toMatchObject({
      title: 'Page',
    })
    await expect(
      ipc.call('chat:summarize-page', SENDERS.chrome, { conversationId }),
    ).resolves.toEqual(ok({ outcome: 'unsupported', reason: 'internal' }))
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
      pageActions: { attach, summarize },
    })
    const state = async () =>
      ((await router.call('chat:get-state', SENDERS.chrome)) as { value: ChatSnapshot }).value
    const { conversationId } = await state()
    await router.call('chat:attach-page', SENDERS.chrome, { conversationId })
    const first = (await state()).attachment?.id ?? 0
    await expect(
      router.call('chat:remove-attachment', SENDERS.chrome, {
        conversationId,
        attachmentId: first,
      }),
    ).resolves.toEqual(ok(undefined))
    expect((await state()).attachment).toBeNull()
    await router.call('chat:attach-page', SENDERS.chrome, { conversationId })
    const attachmentId = (await state()).attachment?.id ?? 0
    await expect(
      router.call('chat:send', SENDERS.chrome, { conversationId, text: 'q', attachmentId }),
    ).resolves.toEqual(ok({ outcome: 'needs-confirmation' }))
    const confirmationId = (await state()).confirmation?.id ?? 0
    expect((await state()).confirmation).toMatchObject({ providerName: 'Cloud', content: 'page' })
    await expect(
      router.call('chat:cancel-send', SENDERS.chrome, { conversationId, confirmationId }),
    ).resolves.toEqual(ok(undefined))
    expect(remote.requests).toEqual([])
    await router.call('chat:send', SENDERS.chrome, { conversationId, text: 'q', attachmentId })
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
      { conversationId: '00000000-0000-4000-8000-000000000001', text: 'x', attachmentId: 0 },
    ],
    [
      'chat:send',
      { conversationId: '00000000-0000-4000-8000-000000000001', text: 'x', attachmentId: '1' },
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
    for (const channel of ['chat:attach-page', 'chat:summarize-page'] as const) {
      await expect(
        ipc.call(channel, SENDERS.chrome, { conversationId: theirs.conversationId }),
      ).resolves.toMatchObject(forbidden)
    }
    expect(attach).not.toHaveBeenCalled()
    expect(summarize).not.toHaveBeenCalled()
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
        ['chat:remove-attachment', { conversationId, attachmentId: 1 }],
        ['chat:confirm-send', { conversationId, confirmationId: 1, remember: true }],
        ['chat:cancel-send', { conversationId, confirmationId: 1 }],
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
    expect((await stateOf(SENDERS.chrome)).messages).toEqual([])
  })
})
