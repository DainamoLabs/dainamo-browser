import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatSnapshot } from '@shared/ipc/contract'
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

beforeEach(() => {
  vi.clearAllMocks()
  states.length = 0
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
  })
  ipc = createTestRouter()
  registerChatHandlers(ipc.router, { service, openLink, openSettings, copyText })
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
      ] as const) {
        const args = payload === undefined ? [] : [payload]
        await expect(ipc.call(channel, sender, ...args)).resolves.toMatchObject(forbidden)
      }
    }
    expect(openLink).not.toHaveBeenCalled()
    expect(openSettings).not.toHaveBeenCalled()
    expect(copyText).not.toHaveBeenCalled()
    expect((await stateOf(SENDERS.chrome)).messages).toEqual([])
  })
})
