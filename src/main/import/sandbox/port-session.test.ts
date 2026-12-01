import { describe, expect, it } from 'vitest'
import type { FromSandbox, SandboxJob, SourcePart } from '../protocol'
import { serveImportPort, type PortLike } from './port-session'
import { SourceFailedError, type PartSink, type SandboxIo } from './run-job'

const job: SandboxJob = {
  tasks: [{ kind: 'bookmarks', format: 'netscape-html', source: 0 }],
  maxItems: 10,
  maxDepth: 5,
  maxVisits: 10,
  since: 0,
  until: 1,
}

class FakePort implements PortLike {
  readonly posted: FromSandbox[] = []
  closed = false
  onmessage: ((event: { readonly data: unknown }) => void) | null = null
  postMessage(message: FromSandbox): void {
    this.posted.push(message)
  }
  close(): void {
    this.closed = true
  }
  send(data: unknown): void {
    this.onmessage?.({ data })
  }
}

/** What the sandbox's sinks received, per part. */
const recording = () => {
  const parts: { part: SourcePart; size: number; bytes: number[]; state: string }[] = []
  const sinkFor = (part: SourcePart, size: number): PartSink => {
    const entry = { part, size, bytes: [] as number[], state: 'open' }
    parts.push(entry)
    return {
      write: (bytes) => {
        entry.bytes.push(...bytes)
      },
      finish: () => {
        entry.state = 'finished'
      },
      discard: () => {
        entry.state = 'discarded'
      },
    }
  }
  return { parts, sinkFor }
}

/** A session whose job reads source 0 once and reports how that went. */
const session = (sinkFor = recording().sinkFor) => {
  const port = new FakePort()
  const outcome: { value: string | null } = { value: null }
  const run = async (_job: SandboxJob, io: SandboxIo) => {
    try {
      await io.read(0, false, sinkFor)
      outcome.value = 'read'
    } catch (error) {
      outcome.value = error instanceof SourceFailedError ? `failed:${error.reason}` : 'error'
    }
    await io.send({ type: 'done' })
  }
  serveImportPort(port, run)
  return { port, outcome }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

describe('the import sandbox’s side of the port (D-087)', () => {
  it('asks for a source, takes its parts chunk by chunk, and acknowledges each', async () => {
    const sink = recording()
    const { port, outcome } = session(sink.sinkFor)
    port.send({ type: 'job', job })
    expect(port.posted).toEqual([{ type: 'read', source: 0, again: false }])
    port.send({
      type: 'source',
      source: 0,
      parts: [
        { part: 'database', size: 3 },
        { part: 'wal', size: 0 },
        { part: 'journal', size: 2 },
      ],
    })
    port.send({ type: 'chunk', bytes: new Uint8Array([1, 2]) })
    port.send({ type: 'chunk', bytes: new Uint8Array([3]) })
    port.send({ type: 'chunk', bytes: new Uint8Array([4, 5]) })
    expect(port.posted.slice(1)).toEqual([
      { type: 'chunk-received' },
      { type: 'chunk-received' },
      { type: 'chunk-received' },
    ])
    port.send({ type: 'source-end' })
    await settle()
    expect(outcome.value).toBe('read')
    expect(sink.parts).toEqual([
      { part: 'database', size: 3, bytes: [1, 2, 3], state: 'finished' },
      { part: 'wal', size: 0, bytes: [], state: 'finished' },
      { part: 'journal', size: 2, bytes: [4, 5], state: 'finished' },
    ])
    expect(port.posted.at(-1)).toEqual({ type: 'done' })
    // Paced: nothing more until main asks.
    port.send({ type: 'next' })
    expect(port.closed).toBe(false)
  })

  it("passes on main's reason when main cannot read the source", async () => {
    const { port, outcome } = session()
    port.send({ type: 'job', job })
    port.send({ type: 'source-failed', source: 0, reason: 'needs-access', detail: 'EPERM' })
    await settle()
    expect(outcome.value).toBe('failed:needs-access')
    expect(port.closed).toBe(false)
  })

  it('keeps in step when a part cannot be held, and reports it at the end', async () => {
    const { port, outcome } = session(() => {
      throw new RangeError('no memory')
    })
    port.send({ type: 'job', job })
    port.send({ type: 'source', source: 0, parts: [{ part: 'file', size: 2 }] })
    port.send({ type: 'chunk', bytes: new Uint8Array(2) })
    expect(port.posted.at(-1)).toEqual({ type: 'chunk-received' })
    port.send({ type: 'source-end' })
    await settle()
    expect(outcome.value).toBe('error')
    expect(port.closed).toBe(false)
  })

  const job0 = { type: 'job', job }
  const source = { type: 'source', source: 0, parts: [{ part: 'file', size: 2 }] }
  it.each([
    ['anything before the job', [{ type: 'next' }]],
    ['a second job', [job0, job0]],
    ['a job with a path in it', [{ type: 'job', job: { ...job, tempDir: '/tmp' } }]],
    [
      'a job with a task naming a file',
      [{ type: 'job', job: { ...job, tasks: [{ ...job.tasks[0], path: '/etc/passwd' }] } }],
    ],
    ['an unknown message', [job0, { type: 'eval', code: 'fetch("https://x.example")' }]],
    ['a source nobody asked for', [job0, { ...source, source: 1 }]],
    ['a source sent twice', [job0, source, source]],
    ['a chunk before the source', [job0, { type: 'chunk', bytes: new Uint8Array(1) }]],
    ['more bytes than announced', [job0, source, { type: 'chunk', bytes: new Uint8Array(3) }]],
    ['a chunk that is not bytes', [job0, source, { type: 'chunk', bytes: [1, 2] }]],
    ['an end before every byte', [job0, source, { type: 'source-end' }]],
    ['a next while nothing waits', [job0, { type: 'next' }]],
    [null, [job0, null]],
  ])('closes the port on %s', async (_name, messages) => {
    const { port } = session()
    for (const message of messages) port.send(message)
    await settle()
    expect(port.closed).toBe(true)
    // Nothing after that is taken.
    const posted = port.posted.length
    port.send(job0)
    expect(port.posted).toHaveLength(posted)
  })
})
