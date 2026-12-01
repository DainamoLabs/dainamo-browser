/**
 * Test-only: the import sandbox's page code run in this process over a Node MessageChannel,
 * behind the real host (`startImportProcess`) and main's real source reading. Everything
 * but the Electron renderer is the code that runs in the app. Never import from app code.
 */
import { EventEmitter } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import { MAX_IMPORT_BYTES, MAX_IMPORT_DATABASE_BYTES } from '@shared/import'
import type { Logger } from '../logging'
import { startImportProcess, type ImportProcess, type SandboxLike } from './import-process'
import type { ImportJob, ToSandbox } from './protocol'
import { serveImportPort, type PortLike } from './sandbox/port-session'
import { copyDatabase, openFileSource, type CopyFile } from './source-files'

/** A sandbox whose page code runs here; `serve` replaces the page's side if given. */
export function inMemorySandbox(serve: (port: PortLike) => void = serveImportPort): SandboxLike {
  const events = new EventEmitter()
  const { port1, port2 } = new MessageChannel()
  let gone = false
  port1.on('message', (data: unknown) => {
    if (!gone) events.emit('message', data)
  })
  port1.on('close', () => {
    if (gone) return
    gone = true
    events.emit('exit', 'port closed')
  })
  serve(port2 as unknown as PortLike)
  setImmediate(() => events.emit('spawn'))
  const sandbox: SandboxLike = {
    postMessage(message: ToSandbox) {
      if (!gone) port1.postMessage(message)
    },
    kill() {
      port1.close()
    },
    on(event: 'message' | 'exit' | 'spawn', listener: (value: never) => void) {
      events.on(event, listener as (value: unknown) => void)
      return sandbox
    },
  }
  return sandbox
}

/** `job` through the real host, main's real file reading and the sandbox's code. */
export function inMemoryImport(
  job: ImportJob,
  log: Logger,
  options: {
    readonly idleTimeoutMs?: number
    readonly serve?: (port: PortLike) => void
    /** How a database is copied (a copy that fails in chosen ways). */
    readonly copy?: CopyFile
  } = {},
): ImportProcess {
  return startImportProcess({
    open: () => inMemorySandbox(options.serve),
    job,
    openSource: (source) =>
      source.database
        ? copyDatabase(source.path, job.tempDir, MAX_IMPORT_DATABASE_BYTES, options.copy)
        : openFileSource(source.path, MAX_IMPORT_BYTES),
    idleTimeoutMs: options.idleTimeoutMs ?? 10_000,
    log,
  })
}
