/**
 * Entry point of the import process: an Electron utility process that main starts for one
 * import and kills when it is done, cancelled or the app quits (D-071). It reads and parses
 * other browsers' files so that work (and any parser bug a hostile file could reach) stays
 * out of the main process. It loads no Electron module and opens no network connection;
 * scripts/verify-build.ts checks its bundle imports only Node's fs, path and sqlite modules.
 */
import { toWorkerSchema, type FromWorker } from '../protocol'
import { runImportJob } from './run-job'

const port = process.parentPort
let started = false
let waiting: (() => void) | null = null

/** Sends a message and resolves once main asks for the next one. */
const send = (message: FromWorker): Promise<void> =>
  new Promise((resolve) => {
    waiting = resolve
    port.postMessage(message)
  })

port.on('message', (event) => {
  const parsed = toWorkerSchema.safeParse(event.data)
  // Main never sends anything else: stop rather than guess.
  if (!parsed.success) process.exit(2)
  const message = parsed.data
  if (message.type === 'next') {
    const resume = waiting
    waiting = null
    resume?.()
    return
  }
  if (started) process.exit(2)
  started = true
  runImportJob(message.job, send).catch(() => {
    // runImportJob reports source problems itself; this is a bug or out of memory. Main
    // sees the exit and reports the import as failed.
    process.exit(1)
  })
})
