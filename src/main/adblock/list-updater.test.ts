import { FiltersEngine } from '@ghostery/adblocker'
import { describe, expect, it, vi } from 'vitest'
import { testLogger } from '../storage/testing'
import { buildEngine, currentEngineVersion, decodeEngineFile, type EngineMeta } from './engine-file'
import type { LoadedEngine } from './engine-store'
import { FILTER_LISTS, MAX_LIST_BYTES } from './filter-lists'
import {
  createListUpdater,
  DownloadError,
  STARTUP_DELAY_MS,
  SWITCH_ON_DELAY_MS,
  UPDATE_INTERVAL_MS,
  type ListUpdaterDeps,
  type UpdateState,
} from './list-updater'

const DAY = UPDATE_INTERVAL_MS
const NOW = 1_800_000_000_000

const listText = (title: string, version: string) =>
  `[Adblock Plus 2.0]\n! Title: ${title}\n! Version: ${version}\n${Array.from(
    { length: 12 },
    (_, i) => `||${title.toLowerCase()}${String(i)}.example^`,
  ).join('\n')}\n`

function loaded(versions: [string, string]): LoadedEngine {
  const meta: EngineMeta = {
    format: 1,
    engineVersion: currentEngineVersion(),
    source: 'bundled',
    lists: [
      { id: 'easylist', version: versions[0] },
      { id: 'easyprivacy', version: versions[1] },
    ],
    listsFetchedAt: 1,
  }
  return { engine: FiltersEngine.empty(), meta }
}

function setup(
  options: {
    enabled?: boolean
    state?: UpdateState
    remote?: [string, string]
    current?: [string, string]
    download?: ListUpdaterDeps['download']
  } = {},
) {
  let enabled = options.enabled ?? true
  let clock = NOW
  const timers: { run: () => void; at: number }[] = []
  const remote = options.remote ?? ['2', '2']
  const written: UpdateState[] = []
  const download = vi.fn<ListUpdaterDeps['download']>(
    options.download ??
      ((url) =>
        Promise.resolve(
          url.endsWith('easylist.txt')
            ? listText('EasyList', remote[0])
            : listText('EasyPrivacy', remote[1]),
        )),
  )
  const parse = vi.fn<ListUpdaterDeps['parse']>((lists) =>
    Promise.resolve(buildEngine(lists).serialize()),
  )
  const replace = vi.fn((file: Uint8Array) => {
    const decoded = decodeEngineFile(file)
    if (decoded === null) return Promise.reject(new Error('bad file'))
    return Promise.resolve({ engine: FiltersEngine.empty(), meta: decoded.meta })
  })
  const log = testLogger()
  const updater = createListUpdater({
    sources: FILTER_LISTS,
    enabled: () => enabled,
    download,
    parse,
    store: {
      current: () => loaded(options.current ?? ['1', '1']),
      replace,
      ready: Promise.resolve(),
    },
    state: {
      read: () => Promise.resolve(options.state ?? { lastCheckAt: null, lastOutcome: null }),
      write: (state) => {
        written.push(state)
        return Promise.resolve()
      },
    },
    minRules: 10,
    log,
    now: () => clock,
    setTimer: (run, ms) => {
      const timer = { run, at: clock + ms }
      timers.push(timer)
      return timer
    },
    clearTimer: (timer) => {
      timers.splice(timers.indexOf(timer as (typeof timers)[number]), 1)
    },
  })
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
  return {
    updater,
    download,
    parse,
    replace,
    log,
    written,
    timers,
    flush,
    setEnabled: (value: boolean) => {
      enabled = value
    },
    /** Moves the clock to the next timer and runs it. */
    async fire() {
      const timer = timers.shift()
      if (timer === undefined) throw new Error('no timer')
      clock = timer.at
      timer.run()
      for (let i = 0; i < 20; i += 1) await flush()
      return timer
    },
  }
}

describe('filter list updates (D-096)', () => {
  it('does nothing while the setting is off, but reads the last check for Settings', async () => {
    const { updater, timers, flush, download } = setup({
      enabled: false,
      state: { lastCheckAt: NOW - DAY * 3, lastOutcome: 'updated' },
    })
    updater.reschedule('startup')
    await flush()
    expect(timers).toEqual([])
    expect(download).not.toHaveBeenCalled()
    expect(updater.state()).toEqual({ lastCheckAt: NOW - DAY * 3, lastOutcome: 'updated' })
  })

  it('cancels a running parse when updates are turned off', async () => {
    const test = setup()
    let parseSignal: AbortSignal | undefined
    test.parse.mockImplementation((_lists, signal) => {
      parseSignal = signal
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new Error('parsing the filter lists was cancelled'))
        })
      })
    })
    const outcome = test.updater.checkNow()
    for (let i = 0; i < 20 && parseSignal === undefined; i += 1) await test.flush()
    expect(parseSignal?.aborted).toBe(false)
    test.setEnabled(false)
    test.updater.reschedule('setting')
    await expect(outcome).resolves.toBe('failed')
    expect(parseSignal?.aborted).toBe(true)
    expect(test.replace).not.toHaveBeenCalled()
  })

  it('checks a minute after startup, then a day later at most', async () => {
    const test = setup()
    test.updater.reschedule('startup')
    await test.flush()
    expect(test.timers.map((t) => t.at - NOW)).toEqual([STARTUP_DELAY_MS])
    await test.fire()
    expect(test.download.mock.calls.map(([url, max]) => [url, max])).toEqual([
      ['https://easylist.to/easylist/easylist.txt', MAX_LIST_BYTES],
      ['https://easylist.to/easylist/easyprivacy.txt', MAX_LIST_BYTES],
    ])
    expect(test.updater.state()).toEqual({
      lastCheckAt: NOW + STARTUP_DELAY_MS,
      lastOutcome: 'updated',
    })
    // The next one is a day after the last check started.
    expect(test.timers.map((t) => t.at)).toEqual([NOW + STARTUP_DELAY_MS + DAY])
  })

  it('waits for a day after the last check, across restarts, whatever its outcome', async () => {
    const test = setup({ state: { lastCheckAt: NOW - 1000, lastOutcome: 'failed' } })
    test.updater.reschedule('startup')
    await test.flush()
    expect(test.timers.map((t) => t.at)).toEqual([NOW - 1000 + DAY])
    test.updater.reschedule('setting')
    await test.flush()
    expect(test.timers).toHaveLength(1)
  })

  it('checks soon after the switch is turned on, and stops when it is turned off', async () => {
    const test = setup({ enabled: false })
    test.setEnabled(true)
    test.updater.reschedule('setting')
    await test.flush()
    expect(test.timers.map((t) => t.at - NOW)).toEqual([SWITCH_ON_DELAY_MS])
    test.setEnabled(false)
    test.updater.reschedule('setting')
    expect(test.timers).toEqual([])
  })

  it('parses off main, stores the engine and records the lists and time', async () => {
    const test = setup({ remote: ['202612030000', '202612030001'] })
    await expect(test.updater.checkNow()).resolves.toBe('updated')
    expect(test.parse).toHaveBeenCalledTimes(1)
    const [file] = test.replace.mock.calls[0] ?? []
    expect(decodeEngineFile(file ?? new Uint8Array())?.meta).toMatchObject({
      source: 'downloaded',
      lists: [
        { id: 'easylist', version: '202612030000' },
        { id: 'easyprivacy', version: '202612030001' },
      ],
      listsFetchedAt: NOW,
    })
    // The check's time is written before anything is downloaded.
    expect(test.written[0]).toEqual({ lastCheckAt: NOW, lastOutcome: null })
    expect(test.written.at(-1)).toEqual({ lastCheckAt: NOW, lastOutcome: 'updated' })
  })

  it('does not parse lists it already has', async () => {
    const test = setup({ remote: ['1', '1'], current: ['1', '1'] })
    await expect(test.updater.checkNow()).resolves.toBe('unchanged')
    expect(test.parse).not.toHaveBeenCalled()
    expect(test.replace).not.toHaveBeenCalled()
  })

  it.each([
    ['a download error', () => Promise.reject(new DownloadError('status', 'HTTP 503'))],
    ['an HTML page', () => Promise.resolve('<html>captive portal</html>')],
    ['the wrong list', () => Promise.resolve(listText('EasyPrivacy', '9'))],
  ])('keeps the current engine after %s', async (_, download) => {
    const test = setup({ download })
    await expect(test.updater.checkNow()).resolves.toBe('failed')
    expect(test.replace).not.toHaveBeenCalled()
    expect(test.updater.state().lastOutcome).toBe('failed')
    expect(test.log.warn).toHaveBeenCalledWith(
      'filter list update failed; the current lists stay',
      expect.anything(),
    )
  })

  it('runs one check at a time and stops on dispose', async () => {
    let release: (text: string) => void = () => undefined
    const test = setup({
      download: () =>
        new Promise((resolve) => {
          release = resolve
        }),
    })
    const first = test.updater.checkNow()
    await test.flush()
    expect(test.updater.running).toBe(true)
    const second = test.updater.checkNow()
    await test.flush()
    expect(test.download).toHaveBeenCalledTimes(1)
    test.updater.dispose()
    release('not a list')
    await expect(first).resolves.toBe('failed')
    await expect(second).resolves.toBe('failed')
    expect(test.timers).toEqual([])
  })
})
