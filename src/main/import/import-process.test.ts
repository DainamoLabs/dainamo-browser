import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IMPORT_VISIT_CHUNK } from '@shared/import'
import { testLogger } from '../storage/testing'
import { startImportProcess, type ChildProcessLike } from './import-process'
import type { ImportJob, ToWorker } from './protocol'

const job: ImportJob = {
  tasks: [{ kind: 'bookmarks', format: 'netscape-html', path: '/x/bookmarks.html' }],
  tempDir: '/tmp/x',
  maxItems: 10,
  maxDepth: 5,
  maxVisits: 10,
  since: 0,
  until: 1,
}

class FakeChild extends EventEmitter implements ChildProcessLike {
  readonly posted: ToWorker[] = []
  killed = 0
  postMessage(message: ToWorker): void {
    this.posted.push(message)
  }
  kill(): boolean {
    this.killed += 1
    queueMicrotask(() => this.emit('exit', 0))
    return true
  }
}

const start = (idleTimeoutMs = 1000) => {
  const child = new FakeChild()
  const process = startImportProcess({ fork: () => child, job, idleTimeoutMs, log: testLogger() })
  return { child, process }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('startImportProcess (D-071)', () => {
  it('sends the job once the process runs, and relays valid messages in order', async () => {
    const { child, process } = start()
    expect(child.posted).toEqual([])
    child.emit('spawn')
    expect(child.posted).toEqual([{ type: 'job', job }])
    child.emit('message', { type: 'bookmarks-end', invalid: 0, truncated: false })
    child.emit('message', { type: 'done' })
    await expect(process.receive()).resolves.toEqual({
      type: 'bookmarks-end',
      invalid: 0,
      truncated: false,
    })
    process.next()
    expect(child.posted.at(-1)).toEqual({ type: 'next' })
    await expect(process.receive()).resolves.toEqual({ type: 'done' })
    process.kill()
    process.kill()
    expect(child.killed).toBe(1)
    await expect(process.receive()).resolves.toEqual({ type: 'exited' })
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
    ['done'],
    [null],
  ])('kills the process on an invalid message %#', async (message) => {
    const { child, process } = start()
    child.emit('spawn')
    child.emit('message', message)
    await expect(process.receive()).resolves.toEqual({ type: 'exited', invalid: true })
    expect(child.killed).toBe(1)
    // Later messages are ignored.
    child.emit('message', { type: 'done' })
    await expect(process.receive()).resolves.toEqual({ type: 'exited' })
  })

  it('reports a crash', async () => {
    const { child, process } = start()
    const next = process.receive()
    child.emit('exit', 1)
    await expect(next).resolves.toEqual({ type: 'exited' })
    process.next()
    expect(child.posted).toEqual([])
  })

  it('stops a process that stays silent', async () => {
    vi.useFakeTimers()
    const { child, process } = start(500)
    child.emit('spawn')
    const next = process.receive()
    await vi.advanceTimersByTimeAsync(499)
    expect(child.killed).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    await expect(next).resolves.toEqual({ type: 'exited' })
    expect(child.killed).toBe(1)
  })

  it('does not time out once a message has arrived', async () => {
    vi.useFakeTimers()
    const { child, process } = start(500)
    const next = process.receive()
    child.emit('message', { type: 'done' })
    await expect(next).resolves.toEqual({ type: 'done' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(child.killed).toBe(0)
  })
})
