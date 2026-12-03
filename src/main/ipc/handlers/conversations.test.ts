import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatSnapshot } from '@shared/ipc/contract'
import { createChatService, type ChatService } from '../../ai/chat/chat-service'
import { createConversationStore } from '../../ai/chat/conversation-store'
import { chunked, createFakeProvider } from '../../ai/testing/fake-provider'
import { createFakeModelListing, createFakeModelRegistry } from '../../ai/testing/fake-registry'
import { createAiConversationRepository } from '../../storage/ai-conversation-repository'
import { openTestDatabase, testLogger } from '../../storage/testing'
import { registerConversationHandlers } from './conversations'
import {
  createTestRouter,
  forbidden,
  invalid,
  OTHER_CHROME,
  SENDERS,
  type TestRouter,
} from './test-router'

/** The browser UI of a private window (it never sees saved conversations). */
const PRIVATE_CHROME = OTHER_CHROME

let ipc: TestRouter
let service: ChatService
let saving: boolean
let privateWindow: number | null

beforeEach(() => {
  saving = true
  privateWindow = null
  const provider = createFakeProvider({
    id: 'prov',
    displayName: 'Prov',
    location: 'local',
    models: [{ id: 'm1', displayName: 'One' }],
    respond: () => chunked('answer', 50, 0),
  })
  const registry = createFakeModelRegistry([provider], { providerId: 'prov', modelId: 'm1' })
  const holder: { service?: ChatService } = {}
  const store = createConversationStore({
    repository: createAiConversationRepository(openTestDatabase()),
    openIds: () => holder.service?.openConversationIds() ?? new Set(),
    log: testLogger(),
  })
  service = createChatService({
    registry,
    listing: createFakeModelListing(registry),
    isWindow: (uiId) => uiId === SENDERS.chrome || uiId === OTHER_CHROME,
    isPrivate: (uiId) => uiId === privateWindow,
    emitState: () => undefined,
    emitDelta: () => undefined,
    log: testLogger(),
    history: { store, saving: () => saving },
  })
  holder.service = service
  ipc = createTestRouter()
  registerConversationHandlers(ipc.router, { service })
})

afterEach(() => {
  service.dispose()
})

const ok = (value: unknown) => ({ ok: true, value })
const UNKNOWN = '00000000-0000-4000-8000-00000000abcd'

/** Window `uiId` asks a question and waits for the answer; resolves with its conversation id. */
async function chatIn(uiId: number, text = 'hello'): Promise<string> {
  const session = service.session(uiId)
  if (session === undefined) throw new Error('no session')
  expect(session.send(text)).toBe('sent')
  await vi.waitFor(() => {
    expect(session.snapshot().streaming).toBe(false)
  })
  return session.conversationId
}

const listOf = async (sender: number, request: unknown = {}) =>
  (await ipc.call('chat:list-conversations', sender, request)) as {
    ok: boolean
    value: { saving: boolean; conversations: { id: string; title: string }[] }
  }

const URL_SENDERS = Object.values(SENDERS).filter((id) => id !== SENDERS.chrome)

describe('conversation IPC handlers', () => {
  it('lists, opens, renames and deletes saved conversations', async () => {
    const id = await chatIn(SENDERS.chrome, 'Where is the turbine?')
    await chatIn(OTHER_CHROME, 'Another chat')
    expect((await listOf(SENDERS.chrome)).value.conversations).toHaveLength(2)
    expect(
      (await listOf(SENDERS.chrome, { query: 'turbine' })).value.conversations.map((row) => row.id),
    ).toEqual([id])

    // Opening another window's conversation moves it here (D-138).
    const other = service.session(OTHER_CHROME)?.conversationId ?? ''
    const opened = (await ipc.call('chat:open-conversation', SENDERS.chrome, {
      conversationId: other,
    })) as { ok: boolean; value: { outcome: string; snapshot: ChatSnapshot } }
    expect(opened.value.outcome).toBe('opened')
    expect(opened.value.snapshot.conversationId).toBe(other)
    expect(opened.value.snapshot.messages.map((message) => message.text)).toEqual([
      'Another chat',
      'answer',
    ])
    expect(service.session(OTHER_CHROME)?.conversationId).not.toBe(other)

    await expect(
      ipc.call('chat:rename-conversation', SENDERS.chrome, { conversationId: id, title: 'Wind' }),
    ).resolves.toEqual(ok(undefined))
    expect((await listOf(SENDERS.chrome, { query: 'wind' })).value.conversations).toHaveLength(1)
    await expect(
      ipc.call('chat:delete-conversation', SENDERS.chrome, { conversationId: id }),
    ).resolves.toEqual(ok(undefined))
    expect((await listOf(SENDERS.chrome)).value.conversations.map((row) => row.id)).toEqual([other])
  })

  it('counts and deletes all from Settings → AI only', async () => {
    await chatIn(SENDERS.chrome)
    await expect(ipc.call('ai:count-conversations', SENDERS.settings)).resolves.toEqual(
      ok({ count: 1 }),
    )
    await expect(ipc.call('ai:delete-all-conversations', SENDERS.settings)).resolves.toEqual(
      ok({ deleted: 1 }),
    )
    await expect(ipc.call('ai:count-conversations', SENDERS.settings)).resolves.toEqual(
      ok({ count: 0 }),
    )
    for (const sender of [SENDERS.chrome, SENDERS.history, SENDERS.newtab, SENDERS.unknown]) {
      await expect(ipc.call('ai:count-conversations', sender)).resolves.toMatchObject(forbidden)
      await expect(ipc.call('ai:delete-all-conversations', sender)).resolves.toMatchObject(
        forbidden,
      )
    }
  })

  it('refuses every other surface', async () => {
    const id = await chatIn(SENDERS.chrome)
    for (const sender of URL_SENDERS) {
      for (const [channel, payload] of [
        ['chat:list-conversations', {}],
        ['chat:open-conversation', { conversationId: id }],
        ['chat:rename-conversation', { conversationId: id, title: 'x' }],
        ['chat:delete-conversation', { conversationId: id }],
      ] as const) {
        await expect(ipc.call(channel, sender, payload)).resolves.toMatchObject(forbidden)
      }
    }
    expect((await listOf(SENDERS.chrome)).value.conversations).toHaveLength(1)
  })

  it('refuses invalid payloads', async () => {
    for (const [channel, payload] of [
      ['chat:list-conversations', undefined],
      ['chat:list-conversations', { query: 'x'.repeat(65) }],
      ['chat:list-conversations', { query: 'x', extra: 1 }],
      ['chat:list-conversations', { after: { updatedAt: -1, id: UNKNOWN } }],
      ['chat:list-conversations', { after: { updatedAt: 1, id: 'not-a-uuid' } }],
      ['chat:open-conversation', { conversationId: 'not-a-uuid' }],
      ['chat:open-conversation', {}],
      ['chat:rename-conversation', { conversationId: UNKNOWN, title: '' }],
      ['chat:rename-conversation', { conversationId: UNKNOWN, title: 'x'.repeat(401) }],
      ['chat:rename-conversation', { conversationId: UNKNOWN, title: 7 }],
      ['chat:delete-conversation', { conversationId: 42 }],
    ] as const) {
      await expect(ipc.call(channel, SENDERS.chrome, payload)).resolves.toMatchObject(invalid)
    }
    await expect(
      ipc.call('ai:count-conversations', SENDERS.settings, { x: 1 }),
    ).resolves.toMatchObject(invalid)
  })

  it('refuses unknown ids, and a title that is empty once cleaned', async () => {
    const id = await chatIn(SENDERS.chrome)
    for (const [channel, payload] of [
      ['chat:open-conversation', { conversationId: UNKNOWN }],
      ['chat:rename-conversation', { conversationId: UNKNOWN, title: 'x' }],
      ['chat:delete-conversation', { conversationId: UNKNOWN }],
      ['chat:rename-conversation', { conversationId: id, title: '‮​ ' }],
    ] as const) {
      await expect(ipc.call(channel, SENDERS.chrome, payload)).resolves.toMatchObject(invalid)
    }
  })

  it('a private window never sees, opens, renames or deletes saved conversations', async () => {
    const id = await chatIn(SENDERS.chrome)
    privateWindow = PRIVATE_CHROME
    for (const [channel, payload] of [
      ['chat:list-conversations', {}],
      ['chat:open-conversation', { conversationId: id }],
      ['chat:rename-conversation', { conversationId: id, title: 'x' }],
      ['chat:delete-conversation', { conversationId: id }],
    ] as const) {
      await expect(ipc.call(channel, PRIVATE_CHROME, payload)).resolves.toMatchObject(forbidden)
    }
    expect((await listOf(SENDERS.chrome)).value.conversations).toHaveLength(1)
    expect(service.session(SENDERS.chrome)?.conversationId).toBe(id)
  })

  it('with saving off, lists nothing and refuses to open or rename; deleting still works', async () => {
    const id = await chatIn(SENDERS.chrome)
    // Saved (listing writes what waits), then saving is turned off.
    expect((await listOf(SENDERS.chrome)).value.conversations).toHaveLength(1)
    saving = false
    service.savingChanged()
    await expect(listOf(SENDERS.chrome)).resolves.toEqual(
      ok({ saving: false, conversations: [], next: null }),
    )
    await expect(
      ipc.call('chat:open-conversation', SENDERS.chrome, { conversationId: id }),
    ).resolves.toMatchObject(forbidden)
    await expect(
      ipc.call('chat:rename-conversation', SENDERS.chrome, { conversationId: id, title: 'x' }),
    ).resolves.toMatchObject(forbidden)
    await expect(
      ipc.call('chat:delete-conversation', SENDERS.chrome, { conversationId: id }),
    ).resolves.toEqual(ok(undefined))
  })
})
