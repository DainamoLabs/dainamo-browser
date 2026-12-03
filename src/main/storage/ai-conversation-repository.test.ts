import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  createAiConversationRepository,
  type AiConversationRepository,
  type AiMessageRow,
} from './ai-conversation-repository'
import { openTestDatabase } from './testing'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const message = (seq: number, text: string, role = seq % 2 === 1 ? 'user' : 'assistant') =>
  ({ seq, role, text, data: `{"v":1,"n":${String(seq)}}`, createdAt: seq }) satisfies AiMessageRow

let db: DatabaseSync
let repository: AiConversationRepository

beforeEach(() => {
  db = openTestDatabase()
  repository = createAiConversationRepository(db)
})

const rows = (table: string) => db.prepare(`SELECT * FROM ${table}`).all()

async function store(n: number, at: number, texts: readonly string[], title = `Chat ${String(n)}`) {
  await repository.save({
    id: id(n),
    title,
    at,
    upserts: texts.map((text, index) => message(index + 1, text)),
    keep: texts.map((_, index) => index + 1),
  })
}

describe('AI conversation repository', () => {
  it('creates, updates and reads a conversation with its messages in order', async () => {
    await expect(
      repository.save({
        id: id(1),
        title: 'First',
        at: 10,
        upserts: [message(2, 'answer'), message(1, 'question')],
        keep: [1, 2],
      }),
    ).resolves.toEqual({ created: true, evicted: [] })
    // An answer replaced (Regenerate): one row goes, another comes; the title changes.
    await expect(
      repository.save({
        id: id(1),
        title: 'Renamed',
        at: 20,
        upserts: [message(3, 'new answer')],
        keep: [1, 3],
      }),
    ).resolves.toEqual({ created: false, evicted: [] })
    const loaded = await repository.load(id(1), 100)
    expect(loaded).toMatchObject({ id: id(1), title: 'Renamed', createdAt: 10, updatedAt: 20 })
    expect(loaded?.messages.map((row) => [row.seq, row.text])).toEqual([
      [1, 'question'],
      [3, 'new answer'],
    ])
    expect(loaded?.maxSeq).toBe(3)
    // Updating a message replaces its text and data.
    await repository.save({
      id: id(1),
      title: 'Renamed',
      at: 30,
      upserts: [{ ...message(3, 'final answer'), data: '{"v":1,"x":1}' }],
      keep: [1, 3],
    })
    expect((await repository.load(id(1), 100))?.messages[1]).toMatchObject({
      text: 'final answer',
      data: '{"v":1,"x":1}',
    })
    await expect(repository.load(id(2), 100)).resolves.toBeNull()
  })

  it('loads at most the messages asked for, and still reports the highest id', async () => {
    await store(1, 1, ['a', 'b', 'c', 'd'])
    const loaded = await repository.load(id(1), 2)
    expect(loaded?.messages.map((row) => row.seq)).toEqual([1, 2])
    expect(loaded?.maxSeq).toBe(4)
  })

  it('lists newest first, in pages, with message counts', async () => {
    await store(1, 100, ['one'])
    await store(2, 300, ['two', 'answer'])
    await store(3, 200, ['three'])
    await store(4, 300, ['four'])
    const first = await repository.list({ limit: 2 })
    // Same time: the larger id first (a stable order for the cursor).
    expect(first.map((row) => [row.id, row.messageCount])).toEqual([
      [id(4), 1],
      [id(2), 2],
    ])
    const last = first.at(-1)
    if (last === undefined) throw new Error('no rows')
    const second = await repository.list({
      limit: 10,
      after: { updatedAt: last.updatedAt, id: last.id },
    })
    expect(second.map((row) => row.id)).toEqual([id(3), id(1)])
  })

  it('searches titles and message text, case-insensitively, with wildcards taken literally', async () => {
    await store(1, 1, ['How do turbines work?', 'They turn wind into power.'], 'Turbines')
    await store(2, 2, ['100% sure?', 'Yes.'], 'Percent')
    await store(3, 3, ['a_b'], 'Underscore')
    await store(4, 4, ['unrelated'], 'Other')
    const search = async (query: string) =>
      (await repository.list({ query, limit: 10 })).map((row) => row.id)
    expect(await search('TURBINE')).toEqual([id(1)])
    expect(await search('wind into')).toEqual([id(1)])
    expect(await search('100%')).toEqual([id(2)])
    expect(await search('%')).toEqual([id(2)])
    expect(await search('a_b')).toEqual([id(3)])
    expect(await search('_')).toEqual([id(3)])
    expect(await search('nothing like this')).toEqual([])
    // Paged search keeps the filter.
    expect(
      (await repository.list({ query: 'e', limit: 10, after: { updatedAt: 3, id: id(3) } })).map(
        (row) => row.id,
      ),
    ).toEqual([id(2), id(1)])
  })

  it('renames without moving the conversation in the list', async () => {
    await store(1, 5, ['q'])
    await expect(repository.rename(id(1), 'New name')).resolves.toBe(true)
    await expect(repository.rename(id(2), 'Nothing')).resolves.toBe(false)
    expect(await repository.load(id(1), 10)).toMatchObject({ title: 'New name', updatedAt: 5 })
  })

  it('deletes conversations with every message, leaving no rows behind', async () => {
    await store(1, 1, ['secret page text question', 'answer'])
    await store(2, 2, ['keep me'])
    await expect(repository.remove([id(1), id(9)])).resolves.toBe(1)
    expect(rows('ai_conversations')).toHaveLength(1)
    expect(rows('ai_messages').map((row) => row.conversation_id)).toEqual([id(2)])
    await expect(repository.count()).resolves.toBe(1)
    await expect(repository.existing([id(1), id(2)])).resolves.toEqual([id(2)])
    await expect(repository.allIds()).resolves.toEqual([id(2)])
    // All of them, whatever their time (even one stored with a negative time).
    await store(3, -5, ['odd time'])
    await expect(repository.removeAll()).resolves.toBe(2)
    expect(rows('ai_conversations')).toEqual([])
    expect(rows('ai_messages')).toEqual([])
    // Deleting restores SQLite's default (secure_delete only around the delete).
    expect(db.prepare('PRAGMA secure_delete').get()?.secure_delete).toBe(0)
  })

  it('deletes rows not kept, and scrubs what every write frees', async () => {
    await store(1, 1, ['q', 'SECRET-ANSWER', 'q2', 'a2'])
    const freed: string[] = []
    const exec = db.exec.bind(db)
    db.exec = (sql: string) => {
      freed.push(sql)
      exec(sql)
    }
    // Regenerate replaced answer 2 with 5; rows 3 and 4 were dropped by a load.
    await repository.save({
      id: id(1),
      title: 'Chat 1',
      at: 2,
      upserts: [message(5, 'new answer', 'assistant')],
      keep: [1, 5],
    })
    expect((await repository.load(id(1), 10))?.messages.map((row) => row.seq)).toEqual([1, 5])
    expect(freed).toContain('PRAGMA secure_delete = ON')
    expect(db.prepare('PRAGMA secure_delete').get()?.secure_delete).toBe(0)
  })

  it('finds conversations that changed in a time range', async () => {
    await store(1, 100, ['old'])
    await store(2, 200, ['new'])
    await store(3, 300, ['newer'])
    expect((await repository.idsUpdatedSince(200)).sort()).toEqual([id(2), id(3)])
    expect((await repository.idsUpdatedSince(0)).sort()).toEqual([id(1), id(2), id(3)])
  })

  it('keeps the most recent conversations past the cap, never one that is open', async () => {
    for (let n = 1; n <= 4; n += 1) await store(n, n * 10, [`q${String(n)}`])
    // The oldest (1) is open in a window: it stays; the next oldest goes.
    await expect(repository.evict(2, new Set([id(1)]))).resolves.toEqual([id(2)])
    expect((await repository.list({ limit: 10 })).map((row) => row.id)).toEqual([
      id(4),
      id(3),
      id(1),
    ])
    // A new conversation past the cap drops the oldest in the same call.
    await expect(
      repository.save(
        { id: id(5), title: 'Five', at: 50, upserts: [message(1, 'q5')], keep: [1] },
        { max: 3, keep: new Set() },
      ),
    ).resolves.toEqual({ created: true, evicted: [id(1)] })
    // An update of an existing one never evicts.
    await expect(
      repository.save(
        { id: id(5), title: 'Five', at: 60, upserts: [message(2, 'a5')], keep: [1, 2] },
        { max: 1, keep: new Set() },
      ),
    ).resolves.toEqual({ created: false, evicted: [] })
    expect(
      rows('ai_messages')
        .map((row) => row.conversation_id)
        .sort(),
    ).toEqual([id(3), id(4), id(5), id(5)].sort())
  })
})
