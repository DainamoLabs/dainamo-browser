import type { Logger } from '../logging'

/**
 * The filter list parser's protocol (D-095). Main sends `{ lists }` (the lists' texts, in
 * order) once; the utility process answers once and is ended by main.
 */
export type ParseAnswer =
  | { readonly ok: true; readonly engine: Uint8Array }
  | { readonly ok: false; readonly message: string }

/** The parts of an Electron `UtilityProcess` used here. */
export interface ParserProcess {
  postMessage(message: unknown): void
  kill(): boolean
  once(event: 'spawn', listener: () => void): unknown
  once(event: 'exit', listener: (code: number) => void): unknown
  once(event: 'message', listener: (message: unknown) => void): unknown
}

/** Longest a parse may take (real lists take about 0.3 s). */
export const PARSE_TIMEOUT_MS = 60_000

const isAnswer = (value: unknown): value is ParseAnswer => {
  if (typeof value !== 'object' || value === null) return false
  const answer = value as Record<string, unknown>
  return (
    (answer.ok === true && answer.engine instanceof Uint8Array) ||
    (answer.ok === false && typeof answer.message === 'string')
  )
}

/**
 * Parses `lists` in a new utility process (`fork`) and resolves with the serialized engine.
 * The process is ended when it answers, fails, takes longer than `timeoutMs` or `signal` is
 * aborted (updates turned off, or quitting).
 */
export function parseInProcess(
  lists: readonly string[],
  fork: () => ParserProcess,
  log: Logger,
  signal?: AbortSignal,
  timeoutMs = PARSE_TIMEOUT_MS,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new Error('parsing the filter lists was cancelled'))
      return
    }
    const child = fork()
    let settled = false
    const finish = (outcome: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      outcome()
      try {
        child.kill()
      } catch (error) {
        log.warn('could not end the filter list parser', { error })
      }
    }
    const timer = setTimeout(() => {
      finish(() => {
        reject(new Error('parsing the filter lists took too long'))
      })
    }, timeoutMs)
    const cancel = () => {
      finish(() => {
        reject(new Error('parsing the filter lists was cancelled'))
      })
    }
    signal?.addEventListener('abort', cancel, { once: true })
    child.once('spawn', () => {
      child.postMessage({ lists: [...lists] })
    })
    child.once('message', (message) => {
      finish(() => {
        if (!isAnswer(message)) reject(new Error('the filter list parser answered nonsense'))
        else if (message.ok) resolve(message.engine)
        else reject(new Error(`parsing the filter lists failed: ${message.message}`))
      })
    })
    child.once('exit', (code) => {
      finish(() => {
        reject(new Error(`the filter list parser exited (${String(code)})`))
      })
    })
  })
}
