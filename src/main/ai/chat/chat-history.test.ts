import type { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatSnapshot } from '@shared/ipc/contract'
import type { PageAttachmentInput } from '../page/page-text'
import {
  createAiConversationRepository,
  type AiConversationRepository,
} from '../../storage/ai-conversation-repository'
import { openTestDatabase, testLogger } from '../../storage/testing'
import { createFakeProvider, scriptFromMessage, type FakeProvider } from '../testing/fake-provider'
import { createFakeModelListing, createFakeModelRegistry } from '../testing/fake-registry'
import { createChatService, type ChatService } from './chat-service'
import { encodeMessage } from './conversation-format'
import { createConversationStore, type ConversationStore } from './conversation-store'

/**
 * Saved conversations end to end in main (P3-1): the chat service, the conversation store and
 * the real repository on an in-memory profile. Windows 1 and 2 are regular, 3 is private.
 */
const REGULAR = 1
const OTHER = 2
const PRIVATE = 3

const PAGE: PageAttachmentInput = {
  kind: 'page',
  tabId: 1,
  contentsId: 11,
  document: 1,
  url: 'https://page.example/article#part',
  title: 'Fixture Article',
  text: 'PAGE-TEXT-MARKER the article',
  truncated: false,
}

interface Setup {
  readonly service: ChatService
  readonly store: ConversationStore
  readonly db: DatabaseSync
  readonly repository: AiConversationRepository
  readonly calls: string[]
  readonly saving: { value: boolean }
  readonly states: [number, ChatSnapshot][]
  readonly changed: number[]
  readonly consents: Set<string>
  readonly provider: FakeProvider
  readonly privateIds: Set<number>
}

const services: ChatService[] = []

afterEach(() => {
  for (const service of services.splice(0)) service.dispose()
})

function setup(options: { readonly location?: 'local' | 'remote' } = {}): Setup {
  const db = openTestDatabase()
  const real = createAiConversationRepository(db)
  // Every call the repository gets, by method name (private windows must cause none).
  const calls: string[] = []
  const repository = Object.fromEntries(
    Object.entries(real).map(([name, method]) => [
      name,
      (...args: unknown[]) => {
        calls.push(name)
        return (method as (...rest: unknown[]) => unknown)(...args)
      },
    ]),
  ) as unknown as AiConversationRepository
  const provider = createFakeProvider({
    id: 'prov',
    displayName: 'Prov',
    location: options.location ?? 'local',
    models: [{ id: 'm1', displayName: 'Model One' }],
    respond: scriptFromMessage,
  })
  const registry = createFakeModelRegistry([provider], { providerId: 'prov', modelId: 'm1' })
  const saving = { value: true }
  const states: [number, ChatSnapshot][] = []
  const changed: number[] = []
  const consents = new Set<string>()
  const privateIds = new Set([PRIVATE])
  const log = testLogger()
  const holder: { service?: ChatService } = {}
  const store = createConversationStore({
    repository,
    openIds: () => holder.service?.openConversationIds() ?? new Set(),
    log,
    flushDelayMs: 5,
  })
  const service = createChatService({
    registry,
    listing: createFakeModelListing(registry),
    isWindow: (uiId) => [REGULAR, OTHER, PRIVATE].includes(uiId),
    isPrivate: (uiId) => privateIds.has(uiId),
    emitState: (uiId, snapshot) => states.push([uiId, snapshot]),
    emitDelta: () => undefined,
    emitConversationsChanged: (uiId) => changed.push(uiId),
    log,
    history: { store, saving: () => saving.value },
    page: {
      isCurrent: () => true,
      originOf: () => 'https://api.prov.example',
      consented: (providerId) => consents.has(providerId),
      remember: (providerId) => consents.add(providerId),
    },
  })
  holder.service = service
  services.push(service)
  return {
    service,
    store,
    db,
    repository,
    calls,
    saving,
    states,
    changed,
    consents,
    provider,
    privateIds,
  }
}

const sessionOf = (service: ChatService, uiId: number) => {
  const session = service.session(uiId)
  if (session === undefined) throw new Error('no session')
  return session
}

async function ask(service: ChatService, uiId: number, text: string, attach = false) {
  const session = sessionOf(service, uiId)
  const attachmentId = attach ? session.attach(PAGE) : undefined
  expect(session.send(text, attachmentId === undefined ? {} : { attachmentId })).toBe('sent')
  await vi.waitFor(() => {
    expect(session.snapshot().streaming).toBe(false)
  })
}

const QUESTION_STUB = {
  id: 1,
  role: 'user',
  text: 'q',
  status: 'complete',
  model: null,
  truncated: false,
  error: null,
  attachments: [],
  research: null,
  at: 1,
} as const

const rows = (db: DatabaseSync, table: string) => db.prepare(`SELECT * FROM ${table}`).all()

describe('saved conversations', () => {
  it('saves a regular window’s chat in batches, titled by its first question', async () => {
    const { service, store, db, calls } = setup()
    const session = sessionOf(service, REGULAR)
    expect(session.snapshot()).toMatchObject({ saved: true, title: null })
    // A new chat with no messages is not stored.
    store.flush()
    expect(calls).toEqual([])
    await ask(service, REGULAR, '/echo hello there')
    expect(session.snapshot().title).toBe('/echo hello there')
    await vi.waitFor(() => {
      expect(rows(db, 'ai_messages')).toHaveLength(2)
    })
    const [conversation] = rows(db, 'ai_conversations')
    expect(conversation).toMatchObject({ id: session.conversationId, title: '/echo hello there' })
    // Nothing changed: flushing writes nothing more.
    const saves = calls.filter((call) => call === 'save').length
    store.flush()
    expect(calls.filter((call) => call === 'save')).toHaveLength(saves)
  })

  it('never writes per streamed delta: a long answer is one marker and one final row', async () => {
    const { service, db, calls } = setup()
    await ask(service, REGULAR, '/burst 2000')
    await vi.waitFor(() => {
      expect(rows(db, 'ai_messages')).toHaveLength(2)
    })
    // The question and the marker, then the answer as it ended: a few writes, not thousands.
    expect(calls.filter((call) => call === 'save').length).toBeLessThanOrEqual(3)
    const answer = db.prepare("SELECT text, data FROM ai_messages WHERE role = 'assistant'").get()
    expect(answer?.text).toBe('x'.repeat(2000))
    expect(JSON.parse(String(answer?.data))).toMatchObject({ status: 'complete' })
  })

  it('stores a streaming answer as a marker, and closing the window stores it as stopped', async () => {
    const { service, db, store } = setup()
    const session = sessionOf(service, REGULAR)
    expect(session.send('/hang')).toBe('sent')
    store.flush()
    const marker = db.prepare("SELECT text, data FROM ai_messages WHERE role = 'assistant'").get()
    expect(marker?.text).toBe('')
    expect(JSON.parse(String(marker?.data))).toMatchObject({ status: 'streaming' })
    // Reopened without its window having closed (a crash), it says it was not finished.
    const reopened = await store.load(session.conversationId)
    expect(reopened?.messages.at(-1)).toMatchObject({
      status: 'error',
      error: { code: 'not-finished' },
    })
    service.windowClosed(REGULAR)
    const stopped = db.prepare("SELECT data FROM ai_messages WHERE role = 'assistant'").get()
    expect(JSON.parse(String(stopped?.data))).toMatchObject({ status: 'stopped' })
  })

  it('reopens a conversation with its messages and page text; a remote provider asks again', async () => {
    const { service, consents } = setup({ location: 'remote' })
    const first = sessionOf(service, REGULAR)
    const id = first.conversationId
    // The first send with page text asks; the user confirms (without "Don't ask again").
    const attachmentId = first.attach(PAGE)
    expect(first.send('Summarize', { attachmentId })).toBe('needs-confirmation')
    const confirmation = first.snapshot().confirmation
    expect(first.confirm(confirmation?.id ?? 0, false)).toBe('sent')
    await vi.waitFor(() => {
      expect(first.snapshot().streaming).toBe(false)
    })
    // Within the conversation, a follow-up to the same destination does not ask again.
    expect(first.send('And then?')).toBe('sent')
    await vi.waitFor(() => {
      expect(first.snapshot().streaming).toBe(false)
    })
    const before = first.snapshot().messages
    service.windowClosed(REGULAR)

    // Relaunched: the window opens it from the list.
    const page = await service.conversations(OTHER, undefined, undefined)
    expect(page.conversations.map((row) => [row.id, row.title, row.messageCount])).toEqual([
      [id, 'Summarize', 4],
    ])
    await expect(service.open(OTHER, id)).resolves.toBe('opened')
    const reopened = sessionOf(service, OTHER)
    expect(reopened.conversationId).toBe(id)
    expect(reopened.snapshot().messages).toEqual(before)
    expect(reopened.snapshot().messages[0]?.attachments[0]).toMatchObject({
      title: 'Fixture Article',
      url: 'https://page.example/article',
    })
    // "Already sent to this destination" was not saved: continuing asks again.
    expect(reopened.send('One more question')).toBe('needs-confirmation')
    expect(reopened.snapshot().confirmation?.content).toBe('conversation')
    // A stored "Don't ask again" still applies.
    consents.add('prov')
    expect(reopened.send('One more question')).toBe('sent')
    await vi.waitFor(() => {
      expect(reopened.snapshot().streaming).toBe(false)
    })
  })

  it('sends the saved page text again with follow-ups after a reopen', async () => {
    const { service, provider } = setup()
    await ask(service, REGULAR, 'What is this?', true)
    const id = sessionOf(service, REGULAR).conversationId
    const firstRequest = provider.requests[0]
    service.windowClosed(REGULAR)
    await service.open(OTHER, id)
    const session = sessionOf(service, OTHER)
    expect(session.send('Tell me more')).toBe('sent')
    await vi.waitFor(() => {
      expect(session.snapshot().streaming).toBe(false)
    })
    // The page goes again, framed exactly as it was the first time, before its question.
    const followUp = provider.requests[1]
    expect(followUp?.messages[1]).toEqual(firstRequest?.messages[1])
    expect(JSON.stringify(followUp?.messages[1])).toContain('PAGE-TEXT-MARKER')
    expect(followUp?.messages.at(-1)?.content.at(-1)).toEqual({
      kind: 'text',
      text: 'Tell me more',
    })
  })

  it('never saves, lists or opens anything for a private window', async () => {
    const { service, store, calls } = setup()
    const session = sessionOf(service, PRIVATE)
    expect(session.snapshot()).toMatchObject({ isPrivate: true, saved: false })
    await ask(service, PRIVATE, 'private question', true)
    store.flush()
    service.windowClosed(PRIVATE)
    store.flush()
    expect(calls).toEqual([])
    expect(service.historyRefusal(PRIVATE, false)).toBe('private')
    expect(service.historyRefusal(REGULAR, true)).toBeNull()
  })

  it('a private window does not see or receive the regular list', async () => {
    const { service, changed } = setup()
    await ask(service, REGULAR, 'regular question')
    sessionOf(service, PRIVATE)
    service.savingChanged()
    expect(changed).not.toContain(PRIVATE)
    expect(changed).toContain(REGULAR)
  })

  it('saves nothing while saving is off, and never a chat held then once it is on again', async () => {
    const { service, db, saving, store, calls } = setup()
    // A chat saved before saving is turned off.
    await ask(service, OTHER, 'kept before')
    store.flush()
    saving.value = false
    service.savingChanged()
    const session = sessionOf(service, REGULAR)
    expect(session.snapshot().saved).toBe(false)
    await ask(service, REGULAR, 'HELD-WHILE-OFF')
    // The kept one continues while off: it is held too.
    await ask(service, OTHER, 'HELD-FOLLOW-UP')
    store.flush()
    expect(rows(db, 'ai_conversations').map((row) => row.title)).toEqual(['kept before'])
    await expect(service.conversations(REGULAR, undefined, undefined)).resolves.toEqual({
      saving: false,
      conversations: [],
      next: null,
    })
    expect(service.historyRefusal(REGULAR, true)).toBe('not-saving')

    // Turned on again (or reset to the default): the held chats stay unsaved, and say so.
    calls.length = 0
    saving.value = true
    service.savingChanged()
    expect(session.snapshot().saved).toBe(false)
    expect(sessionOf(service, OTHER).snapshot().saved).toBe(false)
    await ask(service, REGULAR, 'still held')
    service.windowClosed(OTHER)
    store.flush()
    expect(calls.filter((call) => call === 'save')).toEqual([])
    const everything = JSON.stringify([rows(db, 'ai_conversations'), rows(db, 'ai_messages')])
    expect(everything).not.toContain('HELD-WHILE-OFF')
    expect(everything).not.toContain('HELD-FOLLOW-UP')
    expect(everything).not.toContain('still held')

    // New chat ends that: the next conversation is saved.
    session.reset()
    expect(session.snapshot().saved).toBe(true)
    await ask(service, REGULAR, 'saved again')
    store.flush()
    expect(
      rows(db, 'ai_conversations')
        .map((row) => String(row.title))
        .sort(),
    ).toEqual(['kept before', 'saved again'])
  })

  it('turning saving off and on without new messages keeps saving a chat', async () => {
    const { service, db, saving, store } = setup()
    await ask(service, REGULAR, 'first question')
    saving.value = false
    service.savingChanged()
    // A change that adds no message (choosing a model) does not hold it.
    sessionOf(service, REGULAR).modelsChanged()
    saving.value = true
    service.savingChanged()
    expect(sessionOf(service, REGULAR).snapshot().saved).toBe(true)
    await ask(service, REGULAR, 'second question')
    store.flush()
    expect(rows(db, 'ai_messages')).toHaveLength(4)
  })

  it('turning saving off while an answer streams leaves no marker behind', async () => {
    const { service, db, saving, store } = setup()
    const session = sessionOf(service, REGULAR)
    expect(session.send('/slow')).toBe('sent')
    store.flush()
    await vi.waitFor(() => {
      expect(session.snapshot().messages.at(-1)?.text).toContain('word1')
    })
    saving.value = false
    service.savingChanged()
    session.stop()
    service.windowClosed(REGULAR)
    store.flush()
    const answer = db.prepare("SELECT text, data FROM ai_messages WHERE role = 'assistant'").get()
    expect(JSON.parse(String(answer?.data))).toMatchObject({ status: 'stopped' })
    expect(String(answer?.text)).toContain('word0')
    const reopened = await store.load(session.conversationId)
    expect(reopened?.messages.at(-1)?.status).toBe('stopped')
  })

  it('a private window causes no store call when the setting changes', async () => {
    const { service, saving, store, calls } = setup()
    await ask(service, PRIVATE, 'private chat')
    for (const value of [false, true, false, true]) {
      saving.value = value
      service.savingChanged()
      store.flush()
    }
    service.windowClosed(PRIVATE)
    store.flush()
    expect(calls).toEqual([])
  })

  it('a window stays private for its chat, even if asked again later', async () => {
    const { service, store, calls, privateIds } = setup()
    await ask(service, PRIVATE, 'private chat')
    // The window is closing: asking about it now says it is not private.
    privateIds.delete(PRIVATE)
    expect(service.openConversationIds().has(sessionOf(service, PRIVATE).conversationId)).toBe(
      false,
    )
    expect(service.historyRefusal(PRIVATE, false)).toBe('private')
    service.savingChanged()
    await service.remove({ since: null })
    service.windowClosed(PRIVATE)
    store.flush()
    expect(calls.filter((call) => call !== 'allIds' && call !== 'removeAll')).toEqual([])
  })

  it('deleting an id that is not stored changes nothing, and the window still saves', async () => {
    const { service, db, store } = setup()
    const session = sessionOf(service, REGULAR)
    // The window's own new chat, not stored yet.
    await expect(service.remove({ id: session.conversationId })).resolves.toBe(0)
    await ask(service, REGULAR, 'saved after all')
    store.flush()
    expect(session.snapshot().saved).toBe(true)
    expect(rows(db, 'ai_conversations').map((row) => row.id)).toEqual([session.conversationId])
  })

  it('moves a conversation open in another window instead of copying it', async () => {
    const { service } = setup()
    await ask(service, REGULAR, 'shared question')
    const id = sessionOf(service, REGULAR).conversationId
    await expect(service.open(OTHER, id)).resolves.toBe('opened')
    expect(sessionOf(service, OTHER).conversationId).toBe(id)
    // The first window now has a new, empty chat: never two copies.
    expect(sessionOf(service, REGULAR).conversationId).not.toBe(id)
    expect(sessionOf(service, REGULAR).snapshot().messages).toEqual([])
    const list = await service.conversations(REGULAR, undefined, undefined)
    expect(list.conversations[0]).toMatchObject({ id, current: false, openElsewhere: true })
  })

  it('does not move a conversation while another window is answering in it', async () => {
    const { service } = setup()
    await ask(service, REGULAR, 'first')
    const session = sessionOf(service, REGULAR)
    const id = session.conversationId
    expect(session.send('/hang')).toBe('sent')
    await expect(service.open(OTHER, id)).resolves.toBe('busy')
    expect(session.conversationId).toBe(id)
    expect(session.snapshot().streaming).toBe(true)
    session.stop()
  })

  it('refuses unknown ids', async () => {
    const { service } = setup()
    await expect(service.open(REGULAR, '00000000-0000-4000-8000-000000000000')).resolves.toBe(
      'missing',
    )
    await expect(service.rename('00000000-0000-4000-8000-000000000000', 'x')).resolves.toBe(false)
    await expect(service.remove({ id: '00000000-0000-4000-8000-000000000000' })).resolves.toBe(0)
  })

  it('renames, also in the window showing it, and lists by title or message text', async () => {
    const { service } = setup()
    await ask(service, REGULAR, 'turbines question')
    const id = sessionOf(service, REGULAR).conversationId
    await expect(service.rename(id, '  Wind‮ power  ')).resolves.toBe(true)
    expect(sessionOf(service, REGULAR).snapshot().title).toBe('Wind power')
    await expect(service.rename(id, '​')).resolves.toBe(false)
    const search = async (query: string) =>
      (await service.conversations(REGULAR, query, undefined)).conversations.map((row) => row.id)
    expect(await search('wind')).toEqual([id])
    expect(await search('TURBINES')).toEqual([id])
    expect(await search('heard')).toEqual([id])
    expect(await search('elsewhere')).toEqual([])
  })

  it('deletes a conversation with its page text; a window showing it starts a new chat', async () => {
    const { service, db } = setup()
    await ask(service, REGULAR, 'with a page', true)
    const id = sessionOf(service, REGULAR).conversationId
    await expect(service.remove({ id })).resolves.toBe(1)
    expect(rows(db, 'ai_conversations')).toEqual([])
    expect(rows(db, 'ai_messages')).toEqual([])
    const session = sessionOf(service, REGULAR)
    expect(session.conversationId).not.toBe(id)
    // Nothing writes it back (the window's old state is not saved again).
    await ask(service, REGULAR, 'next chat')
    service.windowClosed(REGULAR)
    const stored = db.prepare('SELECT id FROM ai_conversations').all()
    expect(stored.map((row) => row.id)).not.toContain(id)
    expect(JSON.stringify(rows(db, 'ai_messages'))).not.toContain('PAGE-TEXT-MARKER')
  })

  it('clears conversations by time range, and all of them', async () => {
    const { service, db } = setup()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(1_000_000)
      await ask(service, REGULAR, 'old chat')
      service.windowClosed(REGULAR)
      vi.setSystemTime(5_000_000)
      await ask(service, OTHER, 'new chat')
      sessionOf(service, OTHER)
      const newId = sessionOf(service, OTHER).conversationId
      // The window's chat changed in the range: it is deleted, and the window starts anew.
      await expect(service.remove({ since: 4_000_000 })).resolves.toBe(1)
      expect(sessionOf(service, OTHER).conversationId).not.toBe(newId)
      expect(db.prepare('SELECT title FROM ai_conversations').all()).toEqual([
        { title: 'old chat' },
      ])
      await expect(service.count()).resolves.toBe(1)
      await expect(service.remove({ since: null })).resolves.toBe(1)
      await expect(service.count()).resolves.toBe(0)
      expect(rows(db, 'ai_messages')).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('skips stored messages that are not valid, and loads within the bounds', async () => {
    const { service, db, store } = setup()
    await ask(service, REGULAR, 'question one')
    const id = sessionOf(service, REGULAR).conversationId
    service.windowClosed(REGULAR)
    // A damaged row in the middle, and one that is far too large.
    db.prepare(
      "INSERT INTO ai_messages VALUES (?, 3, 'user', 'x', '{broken', 3), (?, 4, 'robot', 'x', '{}', 4)",
    ).run(id, id)
    const restored = await store.load(id)
    expect(restored?.messages.map((message) => message.id)).toEqual([1, 2])
    expect(restored?.nextId).toBe(5)
    await expect(service.open(OTHER, id)).resolves.toBe('opened')
    // The next write drops the rows that were not loaded.
    await ask(service, OTHER, 'question two')
    store.flush()
    const seqs = db
      .prepare('SELECT seq FROM ai_messages WHERE conversation_id = ? ORDER BY seq')
      .all(id)
      .map((row) => row.seq)
    expect(seqs).toEqual([1, 2, 5, 6])
  })

  it('drops the rows past the size bound at the next write: they never come back', async () => {
    const { db, store } = setup()
    const id = '00000000-0000-4000-8000-0000000000cc'
    db.prepare("INSERT INTO ai_conversations VALUES (?, 'Big', 1, 1)").run(id)
    const insert = db.prepare('INSERT INTO ai_messages VALUES (?, ?, ?, ?, ?, ?)')
    // Five questions with 60,000 characters of page text each: past the 200,000 bound.
    for (let seq = 1; seq <= 5; seq += 1) {
      const row = encodeMessage({
        id: seq,
        role: 'user',
        text: `question ${String(seq)}`,
        status: 'complete',
        model: null,
        truncated: false,
        error: null,
        research: null,
        attachments: [
          {
            kind: 'page',
            title: 'Big',
            url: 'https://big.example/',
            text: 'x'.repeat(60_000),
            truncated: true,
          },
        ],
        at: seq,
      })
      insert.run(id, row.seq, row.role, row.text, row.data, row.createdAt)
    }
    const loaded = await store.load(id)
    expect(loaded?.messages.map((message) => message.id)).toEqual([1, 2, 3])
    expect(loaded?.nextId).toBe(6)
    // A question is added (by a session that restored it): the rows not loaded are deleted.
    const added = {
      ...(loaded?.messages[0] ?? QUESTION_STUB),
      id: 6,
      text: 'next',
      attachments: [],
    }
    store.write({ id, title: 'Big', messages: [...(loaded?.messages ?? []), added] })
    await vi.waitFor(() => {
      expect(
        db
          .prepare('SELECT seq FROM ai_messages WHERE conversation_id = ? ORDER BY seq')
          .all(id)
          .map((row) => row.seq),
      ).toEqual([1, 2, 3, 6])
    })
  })

  it('shows stored page titles cleaned again', async () => {
    const { db, store } = setup()
    const id = '00000000-0000-4000-8000-0000000000dd'
    db.prepare("INSERT INTO ai_conversations VALUES (?, 'Odd', 1, 1)").run(id)
    const row = encodeMessage({
      ...QUESTION_STUB,
      attachments: [
        {
          kind: 'page',
          title: 'Ev\u202Eil\nTitle',
          url: 'https://a.example/',
          text: 't',
          truncated: false,
        },
      ],
    })
    db.prepare('INSERT INTO ai_messages VALUES (?, ?, ?, ?, ?, ?)').run(
      id,
      row.seq,
      row.role,
      row.text,
      row.data,
      row.createdAt,
    )
    const loaded = await store.load(id)
    expect(loaded?.messages[0]?.attachments[0]).toMatchObject({ title: 'Evil Title' })
  })
})
