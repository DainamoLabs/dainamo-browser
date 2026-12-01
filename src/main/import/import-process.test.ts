import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IMPORT_VISIT_CHUNK } from '@shared/import'
import { testLogger } from '../storage/testing'
import { startImportProcess, type SandboxLike } from './import-process'
import type { ImportJob, ToSandbox } from './protocol'
import { ImportReadError, type SourceStream } from './source-files'

const job: ImportJob = {
  tasks: [
    { kind: 'bookmarks', format: 'firefox-places', path: '/x/places.sqlite' },
    { kind: 'history', format: 'firefox-places', path: '/x/places.sqlite' },
  ],
  tempDir: '/tmp/x',
  maxItems: 10,
  maxDepth: 5,
  maxVisits: 10,
  since: 0,
  until: 1,
}

const htmlJob: ImportJob = {
  ...job,
  tasks: [{ kind: 'bookmarks', format: 'netscape-html', path: '/x/bookmarks.html' }],
}

class FakeSandbox extends EventEmitter implements SandboxLike {
  readonly posted: ToSandbox[] = []
  killed = 0
  postMessage(message: ToSandbox): void {
    this.posted.push(message)
  }
  kill(): void {
    this.killed += 1
    queueMicrotask(() => this.emit('exit', 'killed'))
  }
}

/** A source of `sizes` bytes per part (a database and its WAL by default). */
const stream = (sizes = [3, 2], closed = { count: 0 }): SourceStream => ({
  parts: sizes.map((size, index) => ({ part: index === 0 ? 'database' : 'wal', size })),
  async *chunks() {
    for (const size of sizes) {
      await Promise.resolve()
      yield new Uint8Array(size).fill(size)
    }
  },
  close: () => {
    closed.count += 1
    return Promise.resolve()
  },
})

const start = (
  options: {
    idleTimeoutMs?: number
    value?: ImportJob
    openSource?: () => Promise<SourceStream>
  } = {},
) => {
  const sandbox = new FakeSandbox()
  const opened: { path: string; database: boolean }[] = []
  const process = startImportProcess({
    open: () => sandbox,
    job: options.value ?? job,
    openSource: (source) => {
      opened.push(source)
      return options.openSource?.() ?? Promise.resolve(stream())
    },
    idleTimeoutMs: options.idleTimeoutMs ?? 1000,
    log: testLogger(),
  })
  return { sandbox, process, opened }
}

/** Lets the host's promise chains (opening, chunk loop) run. */
const settle = () => new Promise((resolve) => setImmediate(resolve))

afterEach(() => {
  vi.useRealTimers()
})

describe('startImportProcess (D-071, D-087)', () => {
  it('sends the job without paths once the sandbox runs, and relays results in order', async () => {
    const { sandbox, process } = start()
    expect(sandbox.posted).toEqual([])
    sandbox.emit('spawn')
    // Both tasks read the same database: one source, and no path goes to the sandbox.
    expect(sandbox.posted).toEqual([
      {
        type: 'job',
        job: {
          tasks: [
            { kind: 'bookmarks', format: 'firefox-places', source: 0 },
            { kind: 'history', format: 'firefox-places', source: 0 },
          ],
          maxItems: 10,
          maxDepth: 5,
          maxVisits: 10,
          since: 0,
          until: 1,
        },
      },
    ])
    sandbox.emit('message', { type: 'bookmarks-end', invalid: 0, truncated: false })
    await expect(process.receive()).resolves.toEqual({
      type: 'bookmarks-end',
      invalid: 0,
      truncated: false,
    })
    process.next()
    expect(sandbox.posted.at(-1)).toEqual({ type: 'next' })
    // A second `next` lets nothing more through.
    process.next()
    expect(sandbox.posted.filter((message) => message.type === 'next')).toHaveLength(1)
    sandbox.emit('message', { type: 'done' })
    await expect(process.receive()).resolves.toEqual({ type: 'done' })
    // `done` waits for nothing.
    process.next()
    expect(sandbox.posted.filter((message) => message.type === 'next')).toHaveLength(1)
    expect(sandbox.killed).toBe(0)
    process.kill()
    process.kill()
    expect(sandbox.killed).toBe(1)
    await expect(process.receive()).resolves.toEqual({ type: 'exited' })
  })

  it('answers a read with the parts, each chunk after the last was received, then the end', async () => {
    const closed = { count: 0 }
    const { sandbox, opened } = start({ openSource: () => Promise.resolve(stream([3, 2], closed)) })
    sandbox.emit('spawn')
    sandbox.emit('message', { type: 'read', source: 0, again: false })
    await settle()
    expect(opened).toEqual([{ path: '/x/places.sqlite', database: true }])
    expect(sandbox.posted.slice(1)).toEqual([
      {
        type: 'source',
        source: 0,
        parts: [
          { part: 'database', size: 3 },
          { part: 'wal', size: 2 },
        ],
      },
      { type: 'chunk', bytes: new Uint8Array([3, 3, 3]) },
    ])
    sandbox.emit('message', { type: 'chunk-received' })
    await settle()
    expect(sandbox.posted.at(-1)).toEqual({ type: 'chunk', bytes: new Uint8Array([2, 2]) })
    sandbox.emit('message', { type: 'chunk-received' })
    await settle()
    expect(sandbox.posted.at(-1)).toEqual({ type: 'source-end' })
    // The copies are deleted once sent.
    expect(closed.count).toBe(1)
    expect(sandbox.killed).toBe(0)
  })

  it('reports a source main cannot read in the terms the page explains', async () => {
    const { sandbox } = start({
      openSource: () => Promise.reject(new ImportReadError('needs-access', 'stat EPERM')),
    })
    sandbox.emit('spawn')
    sandbox.emit('message', { type: 'read', source: 0, again: false })
    await settle()
    expect(sandbox.posted.at(-1)).toEqual({
      type: 'source-failed',
      source: 0,
      reason: 'needs-access',
      detail: 'stat EPERM',
    })
  })

  it('lets the sandbox read a database once more, a file never twice', async () => {
    const database = start()
    database.sandbox.emit('spawn')
    database.sandbox.emit('message', { type: 'read', source: 0, again: false })
    await settle()
    database.sandbox.emit('message', { type: 'chunk-received' })
    await settle()
    database.sandbox.emit('message', { type: 'chunk-received' })
    await settle()
    // The copy did not open: one more copy.
    database.sandbox.emit('message', { type: 'read', source: 0, again: true })
    await settle()
    expect(database.opened).toHaveLength(2)
    expect(database.sandbox.killed).toBe(0)

    const file = start({ value: htmlJob, openSource: () => Promise.resolve(stream([1])) })
    file.sandbox.emit('spawn')
    file.sandbox.emit('message', { type: 'read', source: 0, again: false })
    await settle()
    file.sandbox.emit('message', { type: 'chunk-received' })
    await settle()
    file.sandbox.emit('message', { type: 'read', source: 0, again: true })
    await expect(file.process.receive()).resolves.toEqual({ type: 'exited', invalid: true })
    expect(file.opened).toHaveLength(1)
  })

  it('holds the sandbox to one result at a time: a flood is a violation, not a queue', async () => {
    const { sandbox, process } = start()
    sandbox.emit('spawn')
    const visits = Array.from({ length: IMPORT_VISIT_CHUNK }, () => ({
      url: 'https://a.example/',
      title: '',
      visitedAt: 1,
      typed: false,
    }))
    // Main has not asked for the next message yet: the second one breaks the protocol.
    for (let index = 0; index < 50; index += 1) sandbox.emit('message', { type: 'history', visits })
    expect(sandbox.killed).toBe(1)
    await expect(process.receive()).resolves.toMatchObject({ type: 'history' })
    await expect(process.receive()).resolves.toEqual({ type: 'exited', invalid: true })
    await expect(process.receive()).resolves.toEqual({ type: 'exited' })
  })

  it.each([
    [
      'a read before main took the last result',
      [
        { type: 'bookmarks-end', invalid: 0, truncated: false },
        { type: 'read', source: 0, again: false },
      ],
    ],
    ['anything after done', [{ type: 'done' }, 'next', { type: 'done' }]],
    ['a source the job does not have', [{ type: 'read', source: 1, again: false }]],
    ['a first read marked again', [{ type: 'read', source: 0, again: true }]],
    ['an acknowledgement nobody waits for', [{ type: 'chunk-received' }]],
    [
      'a result while a source is sent',
      [{ type: 'read', source: 0, again: false }, { type: 'done' }],
    ],
    [
      'a third read',
      [
        { type: 'read', source: 0, again: false },
        'ack',
        'ack',
        { type: 'read', source: 0, again: true },
        'ack',
        'ack',
        { type: 'read', source: 0, again: true },
      ],
    ],
  ])('stops a sandbox that asks for %s', async (_name, messages) => {
    const { sandbox, process } = start()
    sandbox.emit('spawn')
    const delivered: string[] = []
    for (const message of messages) {
      if (message === 'next') {
        delivered.push((await process.receive()).type)
        process.next()
      } else sandbox.emit('message', message === 'ack' ? { type: 'chunk-received' } : message)
      await settle()
    }
    let received = await process.receive()
    while (received.type !== 'exited') {
      delivered.push(received.type)
      received = await process.receive()
    }
    expect(received).toEqual({ type: 'exited', invalid: true })
    expect(sandbox.killed).toBe(1)
  })

  it.each([
    [
      {
        type: 'bookmarks',
        nodes: [{ id: 1, parent: 0, title: 'x', url: 'javascript:x', extra: 1 }],
      },
    ],
    [
      {
        type: 'history',
        visits: Array.from({ length: IMPORT_VISIT_CHUNK + 1 }, () => ({
          url: 'https://a.example/',
          title: '',
          visitedAt: 1,
          typed: false,
        })),
      },
    ],
    [{ type: 'task-failed', kind: 'bookmarks', reason: 'whatever', detail: '' }],
    [{ type: 'read', source: 0, again: false, path: '/etc/passwd' }],
    [{ type: 'chunk', bytes: new Uint8Array(1) }],
    ['done'],
    [null],
  ])('kills the sandbox on an invalid message %#', async (message) => {
    const { sandbox, process } = start()
    sandbox.emit('spawn')
    sandbox.emit('message', message)
    await expect(process.receive()).resolves.toEqual({ type: 'exited', invalid: true })
    expect(sandbox.killed).toBe(1)
    // Later messages are ignored.
    sandbox.emit('message', { type: 'done' })
    await expect(process.receive()).resolves.toEqual({ type: 'exited' })
  })

  it('reports a crash, also while a source is sent', async () => {
    const { sandbox, process } = start()
    sandbox.emit('spawn')
    sandbox.emit('message', { type: 'read', source: 0, again: false })
    await settle()
    const next = process.receive()
    sandbox.emit('exit', 'crashed')
    await expect(next).resolves.toEqual({ type: 'exited' })
    const posted = sandbox.posted.length
    process.next()
    await settle()
    expect(sandbox.posted).toHaveLength(posted)
  })

  it('stops a sandbox that never starts (its page does not load)', async () => {
    vi.useFakeTimers()
    const sandbox = new FakeSandbox()
    const process = startImportProcess({
      open: () => sandbox,
      job,
      openSource: () => Promise.resolve(stream()),
      idleTimeoutMs: 120_000,
      startTimeoutMs: 500,
      log: testLogger(),
    })
    const next = process.receive()
    await vi.advanceTimersByTimeAsync(499)
    expect(sandbox.killed).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    await expect(next).resolves.toEqual({ type: 'exited' })
    expect(sandbox.killed).toBe(1)
    expect(sandbox.posted).toEqual([])
  })

  it('gives a started sandbox the idle timeout, not the start timeout', async () => {
    vi.useFakeTimers()
    const sandbox = new FakeSandbox()
    startImportProcess({
      open: () => sandbox,
      job,
      openSource: () => Promise.resolve(stream()),
      idleTimeoutMs: 2000,
      startTimeoutMs: 500,
      log: testLogger(),
    })
    await vi.advanceTimersByTimeAsync(400)
    sandbox.emit('spawn')
    await vi.advanceTimersByTimeAsync(1500)
    expect(sandbox.killed).toBe(0)
    await vi.advanceTimersByTimeAsync(500)
    expect(sandbox.killed).toBe(1)
  })

  it('stops a sandbox that stays silent', async () => {
    vi.useFakeTimers()
    const { sandbox, process } = start({ idleTimeoutMs: 500 })
    sandbox.emit('spawn')
    const next = process.receive()
    await vi.advanceTimersByTimeAsync(499)
    expect(sandbox.killed).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    await expect(next).resolves.toEqual({ type: 'exited' })
    expect(sandbox.killed).toBe(1)
  })

  it('does not time out while main saves (before it asks for the next message)', async () => {
    vi.useFakeTimers()
    const { sandbox, process } = start({ idleTimeoutMs: 500 })
    sandbox.emit('spawn')
    const next = process.receive()
    sandbox.emit('message', { type: 'bookmarks-end', invalid: 0, truncated: false })
    await expect(next).resolves.toMatchObject({ type: 'bookmarks-end' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(sandbox.killed).toBe(0)
  })
})
