import { app } from 'electron'
import { flushLogs, type Logger } from '../logging'

type Disposer = () => void | Promise<void>

const disposers: { readonly name: string; readonly dispose: Disposer }[] = []

/** Registers cleanup to run once at quit, in reverse registration order. */
export function onShutdown(name: string, dispose: Disposer): void {
  disposers.push({ name, dispose })
}

/**
 * Defers quitting until registered disposers have finished (bounded by `timeoutMs`) and
 * logs are flushed, so services can close databases and persist session state.
 */
export function installShutdownSequence(log: Logger, timeoutMs = 3000): void {
  let phase: 'running' | 'disposing' | 'done' = 'running'

  app.on('will-quit', (event) => {
    if (phase === 'done') return
    event.preventDefault()
    if (phase === 'disposing') return
    phase = 'disposing'
    log.info('shutting down', { steps: disposers.length })

    void runDisposers(log, timeoutMs).finally(() => {
      phase = 'done'
      // Quit from a fresh task: if every step settled synchronously, this callback runs in
      // the microtask checkpoint of the will-quit dispatch itself, where a re-entrant
      // app.quit() is ignored and the app would hang with its quit already cancelled.
      setImmediate(() => {
        app.quit()
      })
    })
  })
}

async function runDisposers(log: Logger, timeoutMs: number): Promise<void> {
  const steps = (async () => {
    for (const { name, dispose } of [...disposers].reverse()) {
      try {
        await dispose()
      } catch (error) {
        log.error(`shutdown step "${name}" failed`, error)
      }
    }
  })()

  let timer: NodeJS.Timeout | undefined
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      resolve('timeout')
    }, timeoutMs)
  })

  const outcome = await Promise.race([steps.then(() => 'done' as const), timedOut])
  clearTimeout(timer)
  if (outcome === 'timeout') log.error(`shutdown did not finish within ${timeoutMs} ms`)

  try {
    await flushLogs()
  } catch (error) {
    // eslint-disable-next-line no-console -- the logger itself failed
    console.error('[lifecycle] failed to flush logs at shutdown', error)
  }
}
