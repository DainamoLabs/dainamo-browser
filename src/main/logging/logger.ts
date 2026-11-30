/**
 * Main-process logger.
 *
 * Every entry is redacted (see `redact.ts`) before it reaches a sink. Sinks:
 * - console: human-readable single lines, from the console level up;
 * - file: JSON Lines in `<directory>/main.log` with size-based rotation, from the file level
 *   up, once `initFileLogging` has been called. Entries logged earlier are buffered.
 *
 * File writes go through one serial async queue (fs/promises), so logging never blocks the
 * main process. Call `flushLogs()` before quitting to wait for queued writes.
 *
 * This module must not import `electron`: the app passes in the log directory.
 */

import { appendFile, mkdir, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { redact, redactString } from './redact'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

/** A level threshold for a sink; `'off'` disables the sink. */
export type LogThreshold = LogLevel | 'off'

export interface LogEntry {
  time: string
  level: LogLevel
  scope: string
  message: string
  context?: unknown
}

export interface Logger {
  debug(message: string, context?: unknown): void
  info(message: string, context?: unknown): void
  warn(message: string, context?: unknown): void
  error(message: string, context?: unknown): void
}

export interface FileLoggingOptions {
  /** Directory for `main.log` and its rotations. Created if missing. */
  directory: string
  /** Minimum level written to the file. Defaults to the current file level (`'info'`). */
  level?: LogThreshold
  /** Rotate before `main.log` would exceed this size. Defaults to 5 MiB. */
  maxBytes?: number
  /** Total number of log files kept, including `main.log`. Defaults to 3. */
  maxFiles?: number
}

export interface LoggingConfig {
  consoleLevel?: LogThreshold
  fileLevel?: LogThreshold
}

const LEVEL_RANK: Record<LogThreshold, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  off: 99,
}

export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024
export const DEFAULT_MAX_FILES = 3
/** Maximum entries kept while waiting for `initFileLogging`. */
export const PRE_INIT_BUFFER_LIMIT = 500

const LOG_FILE_BASENAME = 'main'

interface FileSink {
  readonly directory: string
  readonly maxBytes: number
  readonly maxFiles: number
  /** Current size of main.log in bytes, kept in step with our own writes. */
  size: number
  /** Settles once the directory exists and `size` is known. Never rejects. */
  ready: Promise<void>
}

interface LoggingState {
  consoleLevel: LogThreshold
  fileLevel: LogThreshold
  file: FileSink | null
  /** Entries waiting for `initFileLogging`. */
  preInitBuffer: LogEntry[]
  preInitDropped: number
  /** Serialized lines waiting for the next drain. */
  pendingLines: string[]
  drainScheduled: boolean
  /** Tail of the serial write queue. Never rejects. */
  queue: Promise<void>
  /** True after a write failure was reported, until the next successful write. */
  failureReported: boolean
}

function initialState(): LoggingState {
  return {
    consoleLevel: 'info',
    fileLevel: 'info',
    file: null,
    preInitBuffer: [],
    preInitDropped: 0,
    pendingLines: [],
    drainScheduled: false,
    queue: Promise.resolve(),
    failureReported: false,
  }
}

let state = initialState()

function passes(level: LogLevel, threshold: LogThreshold): boolean {
  return LEVEL_RANK[level] >= LEVEL_RANK[threshold]
}

function logFilePath(directory: string, index: number): string {
  return join(
    directory,
    index === 0 ? `${LOG_FILE_BASENAME}.log` : `${LOG_FILE_BASENAME}.${index}.log`,
  )
}

/** Reports a file-sink failure once per failure streak, without going through the logger. */
function reportFailure(action: string, error: unknown): void {
  if (state.failureReported) return
  state.failureReported = true
  console.error(`[logging] ${action} failed; file log entries may be lost.`, redact(error))
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

// ---------------------------------------------------------------------------
// Console sink

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0')
}

function formatConsoleLine(entry: LogEntry): string {
  const date = new Date(entry.time)
  const time = `${pad(date.getHours(), 2)}:${pad(date.getMinutes(), 2)}:${pad(date.getSeconds(), 2)}.${pad(date.getMilliseconds(), 3)}`
  const head = `${time} ${entry.level.toUpperCase().padEnd(5)} [${entry.scope}] ${entry.message}`
  return entry.context === undefined ? head : `${head} ${JSON.stringify(entry.context)}`
}

function writeConsole(entry: LogEntry): void {
  const line = formatConsoleLine(entry)
  if (entry.level === 'error') console.error(line)
  else if (entry.level === 'warn') console.warn(line)
  else console.log(line)
}

// ---------------------------------------------------------------------------
// File sink

function enqueueLine(entry: LogEntry): void {
  state.pendingLines.push(`${JSON.stringify(entry)}\n`)
  scheduleDrain()
}

function scheduleDrain(): void {
  if (state.drainScheduled) return
  state.drainScheduled = true
  const current = state
  current.queue = current.queue.then(() => drain(current))
}

async function drain(current: LoggingState): Promise<void> {
  current.drainScheduled = false
  const lines = current.pendingLines
  current.pendingLines = []
  const sink = current.file
  if (sink === null || lines.length === 0) return
  try {
    await sink.ready
    await writeLines(sink, lines)
    current.failureReported = false
  } catch (error: unknown) {
    reportFailure('Writing the log file', error)
  }
}

async function writeLines(sink: FileSink, lines: string[]): Promise<void> {
  let chunk = ''
  let chunkBytes = 0
  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line)
    const used = sink.size + chunkBytes
    if (used > 0 && used + lineBytes > sink.maxBytes) {
      if (chunk !== '') await appendChunk(sink, chunk, chunkBytes)
      chunk = ''
      chunkBytes = 0
      await rotate(sink)
    }
    chunk += line
    chunkBytes += lineBytes
  }
  if (chunk !== '') await appendChunk(sink, chunk, chunkBytes)
}

async function appendChunk(sink: FileSink, chunk: string, bytes: number): Promise<void> {
  await appendFile(logFilePath(sink.directory, 0), chunk, 'utf8')
  sink.size += bytes
}

/** main.log → main.1.log → main.2.log …, dropping the oldest. */
async function rotate(sink: FileSink): Promise<void> {
  const oldest = logFilePath(sink.directory, Math.max(sink.maxFiles - 1, 0))
  try {
    await unlink(oldest)
  } catch (error: unknown) {
    if (!isMissingFile(error)) throw error
  }
  for (let index = sink.maxFiles - 2; index >= 0; index--) {
    try {
      await rename(logFilePath(sink.directory, index), logFilePath(sink.directory, index + 1))
    } catch (error: unknown) {
      if (!isMissingFile(error)) throw error
    }
  }
  sink.size = 0
}

async function prepareDirectory(sink: FileSink): Promise<void> {
  await mkdir(sink.directory, { recursive: true })
  try {
    sink.size = (await stat(logFilePath(sink.directory, 0))).size
  } catch (error: unknown) {
    if (!isMissingFile(error)) throw error
    sink.size = 0
  }
}

// ---------------------------------------------------------------------------
// Public API

function makeEntry(level: LogLevel, scope: string, message: string, context: unknown): LogEntry {
  const entry: LogEntry = {
    time: new Date().toISOString(),
    level,
    scope: redactString(scope),
    message: redactString(message),
  }
  if (context !== undefined) entry.context = redact(context)
  return entry
}

function log(level: LogLevel, scope: string, message: string, context: unknown): void {
  const toConsole = passes(level, state.consoleLevel)
  const toFile = passes(level, state.fileLevel)
  if (!toConsole && !toFile) return
  try {
    const entry = makeEntry(level, scope, message, context)
    if (toConsole) writeConsole(entry)
    if (!toFile) return
    if (state.file !== null) {
      enqueueLine(entry)
      return
    }
    state.preInitBuffer.push(entry)
    if (state.preInitBuffer.length > PRE_INIT_BUFFER_LIMIT) {
      state.preInitBuffer.shift()
      state.preInitDropped++
    }
  } catch (error: unknown) {
    // Logging must never throw into callers; report through the console instead.
    console.error('[logging] Failed to record a log entry.', error)
  }
}

/** Creates a logger whose entries are tagged with `scope` (for example `'tabs'`). */
export function createLogger(scope: string): Logger {
  return {
    debug: (message, context) => {
      log('debug', scope, message, context)
    },
    info: (message, context) => {
      log('info', scope, message, context)
    },
    warn: (message, context) => {
      log('warn', scope, message, context)
    },
    error: (message, context) => {
      log('error', scope, message, context)
    },
  }
}

/** Changes the console and/or file level thresholds. */
export function configureLogging(config: LoggingConfig): void {
  if (config.consoleLevel !== undefined) state.consoleLevel = config.consoleLevel
  if (config.fileLevel !== undefined) state.fileLevel = config.fileLevel
}

/**
 * Starts writing JSON Lines to `<directory>/main.log` and writes entries buffered so far.
 * The returned promise resolves once the directory is ready; it never rejects (failures are
 * reported once via `console.error`). Calling it again switches to the new directory.
 */
export function initFileLogging(options: FileLoggingOptions): Promise<void> {
  if (options.level !== undefined) state.fileLevel = options.level
  const sink: FileSink = {
    directory: options.directory,
    maxBytes: Math.max(1, options.maxBytes ?? DEFAULT_MAX_BYTES),
    maxFiles: Math.max(1, Math.floor(options.maxFiles ?? DEFAULT_MAX_FILES)),
    size: 0,
    ready: Promise.resolve(),
  }
  sink.ready = prepareDirectory(sink).catch((error: unknown) => {
    reportFailure('Preparing the log directory', error)
  })
  state.file = sink
  state.queue = state.queue.then(() => sink.ready)

  const buffered = state.preInitBuffer
  const dropped = state.preInitDropped
  state.preInitBuffer = []
  state.preInitDropped = 0
  if (dropped > 0) {
    enqueueLine({
      time: buffered[0]?.time ?? new Date().toISOString(),
      level: 'warn',
      scope: 'logging',
      message: `${dropped} entries dropped before file logging was initialized`,
    })
  }
  for (const entry of buffered) {
    if (passes(entry.level, state.fileLevel)) enqueueLine(entry)
  }
  return sink.ready
}

/** Resolves once every entry queued so far has been written (or has failed to write). */
export function flushLogs(): Promise<void> {
  return state.queue
}

/**
 * Test-only: waits for queued writes, then restores the initial state (levels, buffers,
 * file sink). Never call this from app code.
 */
export async function resetLoggingForTests(): Promise<void> {
  await state.queue
  state = initialState()
}
