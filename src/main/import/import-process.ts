import type { Logger } from '../logging'
import {
  fromSandboxSchema,
  sandboxJobOf,
  SOURCE_CHUNK_BYTES,
  type ImportJob,
  type ResultMessage,
  type ToSandbox,
} from './protocol'
import { failureOf, type SourceStream } from './source-files'

/** The part of the import sandbox the host uses (so tests can fake it). */
export interface SandboxLike {
  postMessage(message: ToSandbox): void
  kill(): void
  /** Each message the sandbox's page posts on its port (not validated yet). */
  on(event: 'message', listener: (message: unknown) => void): this
  /** The sandbox is gone: closed, crashed, or its page failed to load. */
  on(event: 'exit', listener: (reason: string) => void): this
  /** The page has its port: messages can flow. */
  on(event: 'spawn', listener: () => void): this
}

/** One import sandbox running one job. */
export interface ImportProcess {
  /**
   * The next result, validated; `{ type: 'exited' }` once the sandbox is gone (killed,
   * crashed, or silent for longer than the idle timeout) and a message that failed
   * validation or broke the protocol as `{ type: 'exited', invalid: true }` (the sandbox is
   * killed).
   */
  receive(): Promise<ResultMessage | { readonly type: 'exited'; readonly invalid?: boolean }>
  /** Lets the sandbox send its next message. */
  next(): void
  /** Ends the sandbox (idempotent). */
  kill(): void
}

export interface ImportProcessOptions {
  readonly open: () => SandboxLike
  readonly job: ImportJob
  /**
   * Opens source `path` for reading (a database is copied first; `again` after a copy that
   * did not open). Throws ImportReadError for a source that cannot be read.
   */
  readonly openSource: (source: {
    readonly path: string
    readonly database: boolean
  }) => Promise<SourceStream>
  /** Longest wait for a message before the sandbox is considered stuck and killed. */
  readonly idleTimeoutMs: number
  /**
   * Longest wait for the sandbox to start (its page loaded, holding its port) before it is
   * considered stuck and killed; `idleTimeoutMs` if not given.
   */
  readonly startTimeoutMs?: number
  readonly log: Logger
}

/** The sandbox broke the protocol (asked for something it may not, or out of turn). */
class SandboxViolation extends Error {
  constructor(what: string) {
    super(`import sandbox protocol violation: ${what}`)
    this.name = 'SandboxViolation'
  }
}

/**
 * Starts the import sandbox for `job` (D-071, D-087). Main reads every file itself and hands
 * the sandbox bytes only when it asks for a source of this job; every message is checked
 * against the protocol before main looks at it, and anything else kills the sandbox.
 */
export function startImportProcess(options: ImportProcessOptions): ImportProcess {
  const { log } = options
  const { job, sources } = sandboxJobOf(options.job)
  const sandbox = options.open()
  type Delivered = ResultMessage | { type: 'exited'; invalid?: boolean }
  const queue: Delivered[] = []
  let waiter: ((message: Delivered) => void) | null = null
  let exited = false
  let killed = false
  let timer: NodeJS.Timeout | undefined
  /** Reads per source: one, and a second one for a database copy that did not open. */
  const reads = sources.map(() => 0)
  /** Set while main streams a source: the sandbox may only acknowledge chunks. */
  let serving: { acknowledged: (() => void) | null } | null = null
  /**
   * Set from a result's delivery until main calls `next`: the sandbox must wait, so at
   * most one result is ever queued here, whatever a compromised sandbox sends.
   */
  let awaitingNext = false
  /** The sandbox said `done`: it may send nothing more. */
  let finished = false

  const deliver = (message: Delivered) => {
    if (waiter !== null) {
      const resolve = waiter
      waiter = null
      resolve(message)
    } else queue.push(message)
  }

  const kill = () => {
    clearTimeout(timer)
    if (killed) return
    killed = true
    if (!exited) sandbox.kill()
    serving?.acknowledged?.()
  }

  /** Main now waits for the sandbox: it must answer (or start) within `timeoutMs`. */
  const awaitAnswer = (timeoutMs = options.idleTimeoutMs, what = 'stopped answering') => {
    clearTimeout(timer)
    if (gone()) return
    timer = setTimeout(() => {
      log.warn(`the import sandbox ${what}; stopping it`, { timeoutMs })
      kill()
      deliver({ type: 'exited' })
    }, timeoutMs)
  }

  const post = (message: ToSandbox) => {
    if (gone()) return
    sandbox.postMessage(message)
    awaitAnswer()
  }

  const violation = (error: unknown) => {
    log.warn('the import sandbox sent an invalid message; stopping it', { error })
    kill()
    deliver({ type: 'exited', invalid: true })
  }

  /** The sandbox was stopped or went away (checked after each wait). */
  const gone = () => killed || exited

  /** Closes a source and deletes its copies. */
  const closeStream = async (stream: SourceStream) => {
    await stream.close().catch((error: unknown) => {
      log.error('could not remove an import copy', { error })
    })
  }

  /** Answers a `read`: the source's parts, then its bytes chunk by chunk. */
  const serve = async (index: number) => {
    const source = sources[index]
    if (source === undefined) throw new SandboxViolation('unknown source')
    const state: { acknowledged: (() => void) | null } = { acknowledged: null }
    serving = state
    let stream: SourceStream | null = null
    try {
      stream = await options.openSource(source)
      if (gone()) return
      post({ type: 'source', source: index, parts: [...stream.parts] })
      for await (const bytes of stream.chunks(SOURCE_CHUNK_BYTES)) {
        if (gone()) return
        const acknowledged = new Promise<void>((resolve) => {
          state.acknowledged = resolve
        })
        post({ type: 'chunk', bytes })
        await acknowledged
      }
      if (gone()) return
      // Every byte went, and the files did not change meanwhile: the copies can go before
      // the sandbox parses (and perhaps asks for a fresh copy).
      const sent = stream
      stream = null
      await closeStream(sent)
      if (gone()) return
      serving = null
      post({ type: 'source-end' })
    } catch (error) {
      const reason = failureOf(error)
      if (reason === 'failed') log.error('could not read an import source', { error })
      const detail = error instanceof Error ? error.message.slice(0, 200) : 'error'
      serving = null
      post({ type: 'source-failed', source: index, reason, detail })
    } finally {
      if (stream !== null) await closeStream(stream)
    }
  }

  sandbox.on('spawn', () => {
    post({ type: 'job', job })
  })
  // A page that never loads, or a renderer that hangs before it takes its port, would
  // otherwise leave the import "reading" for ever.
  awaitAnswer(options.startTimeoutMs ?? options.idleTimeoutMs, 'did not start')
  sandbox.on('message', (raw) => {
    if (killed) return
    clearTimeout(timer)
    const parsed = fromSandboxSchema.safeParse(raw)
    if (!parsed.success) {
      violation(parsed.error)
      return
    }
    const message = parsed.data
    try {
      if (message.type === 'chunk-received') {
        const acknowledged = serving?.acknowledged
        if (acknowledged === null || acknowledged === undefined)
          throw new SandboxViolation('unexpected acknowledgement')
        if (serving !== null) serving.acknowledged = null
        acknowledged()
        return
      }
      if (finished) throw new SandboxViolation(`${message.type} after done`)
      if (awaitingNext) throw new SandboxViolation(`${message.type} before next`)
      if (serving !== null) throw new SandboxViolation(`${message.type} while a source is read`)
      if (message.type === 'read') {
        const done = reads[message.source]
        const source = sources[message.source]
        if (done === undefined || source === undefined) throw new SandboxViolation('source')
        // A second read only for a database copy that did not open, and only once.
        if (done >= (source.database ? 2 : 1) || message.again !== done > 0)
          throw new SandboxViolation('read again')
        reads[message.source] = done + 1
        serve(message.source).catch((error: unknown) => {
          violation(error)
        })
        return
      }
      awaitingNext = true
      if (message.type === 'done') finished = true
      deliver(message)
    } catch (error) {
      violation(error)
    }
  })
  sandbox.on('exit', (reason) => {
    exited = true
    clearTimeout(timer)
    if (!killed) log.info('the import sandbox exited', { reason })
    serving?.acknowledged?.()
    deliver({ type: 'exited' })
  })

  return {
    receive() {
      const queued = queue.shift()
      if (queued !== undefined) return Promise.resolve(queued)
      if (exited || killed) return Promise.resolve({ type: 'exited' })
      return new Promise((resolve) => {
        waiter = resolve
      })
    },
    next() {
      // Only a delivered result is waiting for this; `done` waits for nothing.
      if (!awaitingNext || finished) return
      awaitingNext = false
      post({ type: 'next' })
    },
    kill,
  }
}
