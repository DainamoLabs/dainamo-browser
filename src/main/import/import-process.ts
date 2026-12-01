import type { Logger } from '../logging'
import { fromWorkerSchema, type FromWorker, type ImportJob, type ToWorker } from './protocol'

/** The part of Electron's `UtilityProcess` the host uses (so tests can fake it). */
export interface ChildProcessLike {
  postMessage(message: ToWorker): void
  kill(): boolean
  on(event: 'message', listener: (message: unknown) => void): this
  on(event: 'exit', listener: (code: number) => void): this
  on(event: 'spawn', listener: () => void): this
}

/** One import process running one job. */
export interface ImportProcess {
  /**
   * The next message, validated; `{ type: 'exited' }` once the process is gone (killed,
   * crashed, or silent for longer than the idle timeout) and a message that failed
   * validation as `{ type: 'exited', invalid: true }` (the process is killed).
   */
  receive(): Promise<FromWorker | { readonly type: 'exited'; readonly invalid?: boolean }>
  /** Lets the process send its next message. */
  next(): void
  /** Ends the process (idempotent). */
  kill(): void
}

export interface ImportProcessOptions {
  readonly fork: () => ChildProcessLike
  readonly job: ImportJob
  /** Longest wait for a message before the process is considered stuck and killed. */
  readonly idleTimeoutMs: number
  readonly log: Logger
}

/**
 * Starts the import process for `job` (D-071). Every message is checked against the
 * protocol before main looks at it; anything else kills the process.
 */
export function startImportProcess(options: ImportProcessOptions): ImportProcess {
  const { log } = options
  const child = options.fork()
  const queue: (FromWorker | { type: 'exited'; invalid?: boolean })[] = []
  let waiter: ((message: (typeof queue)[number]) => void) | null = null
  let exited = false
  let killed = false
  let timer: NodeJS.Timeout | undefined

  const deliver = (message: (typeof queue)[number]) => {
    clearTimeout(timer)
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
    if (!exited) child.kill()
  }

  child.on('spawn', () => {
    child.postMessage({ type: 'job', job: options.job })
  })
  child.on('message', (raw) => {
    if (killed) return
    const parsed = fromWorkerSchema.safeParse(raw)
    if (!parsed.success) {
      log.warn('the import process sent an invalid message; stopping it')
      kill()
      deliver({ type: 'exited', invalid: true })
      return
    }
    deliver(parsed.data)
  })
  child.on('exit', (code) => {
    exited = true
    clearTimeout(timer)
    if (!killed) log.info('the import process exited', { code })
    deliver({ type: 'exited' })
  })

  return {
    receive() {
      const queued = queue.shift()
      if (queued !== undefined) return Promise.resolve(queued)
      if (exited || killed) return Promise.resolve({ type: 'exited' })
      return new Promise((resolve) => {
        waiter = resolve
        clearTimeout(timer)
        timer = setTimeout(() => {
          log.warn('the import process stopped answering; stopping it', {
            timeoutMs: options.idleTimeoutMs,
          })
          kill()
          deliver({ type: 'exited' })
        }, options.idleTimeoutMs)
      })
    },
    next() {
      clearTimeout(timer)
      if (!killed && !exited) child.postMessage({ type: 'next' })
    },
    kill,
  }
}
