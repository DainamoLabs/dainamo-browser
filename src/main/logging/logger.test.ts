import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import {
  configureLogging,
  createLogger,
  flushLogs,
  initFileLogging,
  PRE_INIT_BUFFER_LIMIT,
  resetLoggingForTests,
} from './logger'
import type { LogEntry } from './logger'
import { REDACTED } from './redact'

let dir: string
let consoleLog: MockInstance<typeof console.log>
let consoleWarn: MockInstance<typeof console.warn>
let consoleError: MockInstance<typeof console.error>

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dainamo-logging-'))
  consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(async () => {
  await resetLoggingForTests()
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

async function readEntries(file = 'main.log'): Promise<LogEntry[]> {
  const text = await readFile(join(dir, file), 'utf8')
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as LogEntry)
}

describe('file sink', () => {
  it('writes redacted JSON lines', async () => {
    configureLogging({ consoleLevel: 'off' })
    await initFileLogging({ directory: dir })
    const log = createLogger('tabs')

    log.info('opened https://u:p@example.com/?token=abc', { tabId: 3, apiKey: 'k-123' })
    log.error('request failed', new Error('Bearer abc.def'))
    await flushLogs()

    const entries = await readEntries()
    expect(entries).toHaveLength(2)
    expect(entries[0]).toEqual({
      time: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) as unknown,
      level: 'info',
      scope: 'tabs',
      message: `opened https://${REDACTED}@example.com/?token=${REDACTED}`,
      context: { tabId: 3, apiKey: REDACTED },
    })
    expect(entries[1]).toMatchObject({
      level: 'error',
      context: { name: 'Error', message: `Bearer ${REDACTED}` },
    })
    const raw = await readFile(join(dir, 'main.log'), 'utf8')
    expect(raw).not.toContain('k-123')
    expect(raw).not.toContain('abc.def')
    expect(raw).not.toContain('u:p@')
  })

  it('creates a missing directory', async () => {
    const nested = join(dir, 'a', 'b')
    await initFileLogging({ directory: nested })
    createLogger('x').warn('hello')
    await flushLogs()
    expect((await readdir(nested)).sort()).toEqual(['main.log'])
  })

  it('appends to an existing log file', async () => {
    await writeFile(join(dir, 'main.log'), '{"old":true}\n')
    await initFileLogging({ directory: dir })
    createLogger('x').info('new')
    await flushLogs()
    const text = await readFile(join(dir, 'main.log'), 'utf8')
    expect(text.startsWith('{"old":true}\n')).toBe(true)
    expect(text).toContain('"message":"new"')
  })

  it('only writes entries at or above the file level', async () => {
    configureLogging({ consoleLevel: 'off' })
    await initFileLogging({ directory: dir, level: 'warn' })
    const log = createLogger('levels')
    log.debug('d')
    log.info('i')
    log.warn('w')
    log.error('e')
    await flushLogs()
    expect((await readEntries()).map((entry) => entry.message)).toEqual(['w', 'e'])

    configureLogging({ fileLevel: 'debug' })
    log.debug('d2')
    await flushLogs()
    expect((await readEntries()).map((entry) => entry.message)).toEqual(['w', 'e', 'd2'])
  })

  it('rotates files and drops the oldest', async () => {
    configureLogging({ consoleLevel: 'off' })
    const maxBytes = 400
    await initFileLogging({ directory: dir, maxBytes, maxFiles: 3 })
    const log = createLogger('rotation')
    const total = 40
    for (let i = 0; i < total; i++) log.info(`entry ${String(i).padStart(3, '0')}`)
    await flushLogs()

    expect((await readdir(dir)).sort()).toEqual(['main.1.log', 'main.2.log', 'main.log'])
    for (const file of ['main.log', 'main.1.log', 'main.2.log']) {
      expect((await stat(join(dir, file))).size).toBeLessThanOrEqual(maxBytes)
    }
    const kept = [
      ...(await readEntries('main.2.log')),
      ...(await readEntries('main.1.log')),
      ...(await readEntries('main.log')),
    ].map((entry) => entry.message)
    expect(kept.length).toBeLessThan(total)
    expect(kept.at(-1)).toBe(`entry ${String(total - 1).padStart(3, '0')}`)
    // Files hold contiguous, ordered runs of the newest entries.
    const numbers = kept.map((message) => Number(message.slice('entry '.length)))
    expect(numbers).toEqual(numbers.map((_, index) => total - numbers.length + index))
  })

  it('counts an existing file toward the rotation size', async () => {
    await writeFile(join(dir, 'main.log'), `${'x'.repeat(390)}\n`)
    await initFileLogging({ directory: dir, maxBytes: 400 })
    createLogger('x').info('after')
    await flushLogs()
    expect((await readFile(join(dir, 'main.1.log'), 'utf8')).startsWith('xxx')).toBe(true)
    expect((await readEntries()).map((entry) => entry.message)).toEqual(['after'])
  })

  it('buffers entries logged before initialization', async () => {
    configureLogging({ consoleLevel: 'off' })
    const log = createLogger('boot')
    log.debug('too verbose')
    log.info('early')
    log.warn('early warning')
    await flushLogs()

    await initFileLogging({ directory: dir })
    log.info('late')
    await flushLogs()
    expect((await readEntries()).map((entry) => entry.message)).toEqual([
      'early',
      'early warning',
      'late',
    ])
  })

  it('caps the pre-init buffer and notes how many entries were dropped', async () => {
    configureLogging({ consoleLevel: 'off' })
    const log = createLogger('boot')
    const extra = 7
    for (let i = 0; i < PRE_INIT_BUFFER_LIMIT + extra; i++) log.info(`m${i}`)

    await initFileLogging({ directory: dir })
    await flushLogs()
    const entries = await readEntries()
    expect(entries).toHaveLength(PRE_INIT_BUFFER_LIMIT + 1)
    expect(entries[0]).toMatchObject({
      level: 'warn',
      scope: 'logging',
      message: `${extra} entries dropped before file logging was initialized`,
    })
    expect(entries[1]?.message).toBe(`m${extra}`)
    expect(entries.at(-1)?.message).toBe(`m${PRE_INIT_BUFFER_LIMIT + extra - 1}`)
  })

  it('reports write failures once without throwing', async () => {
    configureLogging({ consoleLevel: 'off' })
    const notADirectory = join(dir, 'file')
    await writeFile(notADirectory, 'occupied')

    await expect(initFileLogging({ directory: notADirectory })).resolves.toBeUndefined()
    const log = createLogger('broken')
    expect(() => {
      log.error('first')
    }).not.toThrow()
    await expect(flushLogs()).resolves.toBeUndefined()
    log.error('second')
    await flushLogs()

    expect(consoleError).toHaveBeenCalledTimes(1)
    expect(String(consoleError.mock.calls[0]?.[0])).toContain('[logging]')
  })
})

describe('console sink', () => {
  it('routes levels to console methods and filters by console level', () => {
    const log = createLogger('ui')
    log.debug('hidden by default')
    log.info('shown')
    log.warn('careful')
    log.error('broken', { password: 'pw' })

    expect(consoleLog).toHaveBeenCalledTimes(1)
    expect(consoleLog.mock.calls[0]?.[0]).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3} INFO {2}\[ui\] shown$/)
    expect(consoleWarn.mock.calls[0]?.[0]).toMatch(/ WARN {2}\[ui\] careful$/)
    expect(consoleError.mock.calls[0]?.[0]).toMatch(
      / ERROR \[ui\] broken \{"password":"\[REDACTED\]"\}$/,
    )

    configureLogging({ consoleLevel: 'debug' })
    log.debug('now visible')
    expect(consoleLog).toHaveBeenCalledTimes(2)

    configureLogging({ consoleLevel: 'error' })
    log.warn('filtered')
    expect(consoleWarn).toHaveBeenCalledTimes(1)
  })

  it('never throws for awkward context values', () => {
    const cyclic: Record<string, unknown> = { big: 1n }
    cyclic.self = cyclic
    const log = createLogger('odd')
    expect(() => {
      log.info('cyclic', cyclic)
    }).not.toThrow()
    expect(consoleLog.mock.calls[0]?.[0]).toContain('"self":"[Circular]"')
  })
})

describe('resetLoggingForTests', () => {
  it('restores default levels', async () => {
    configureLogging({ consoleLevel: 'debug' })
    await resetLoggingForTests()
    createLogger('x').debug('hidden')
    expect(consoleLog).not.toHaveBeenCalled()
  })
})
