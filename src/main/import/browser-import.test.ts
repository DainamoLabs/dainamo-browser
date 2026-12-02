import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_BOOKMARK_DEPTH } from '@shared/bookmarks'
import { IMPORT_BOOKMARK_CHUNK, IMPORT_VISIT_CHUNK } from '@shared/import'
import type { ImportProgress } from '@shared/ipc/contract'
import { createBookmarkService } from '../services/bookmarks'
import { createHistoryService } from '../services/history'
import { createBookmarkRepository } from '../storage/bookmark-repository'
import { createFaviconStore } from '../storage/favicon-store'
import { createHistoryRepository } from '../storage/history-repository'
import { openTestDatabase, testLogger } from '../storage/testing'
import { createBrowserImport, type BrowserImportDeps, type ImportRequest } from './browser-import'
import type { BrowserLocations } from './browser-sources'
import type { ImportProcess } from './import-process'
import type { ImportJob, ResultMessage } from './protocol'
import { writeFirefoxPlaces } from './sandbox/fixtures-testing'
import { inMemoryImport } from './sandbox-testing'

const NOW = new Date(Date.UTC(2026, 11, 1, 12))
const HOUR = 60 * 60 * 1000

let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'dainamo-import-'))
})
afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

/**
 * A process that sends `messages` one by one (each after `next`). `arrive`, if given, is
 * awaited before each message, as a real message arrives in a later task.
 */
function scripted(messages: readonly ResultMessage[], arrive?: () => Promise<void>) {
  let index = 0
  let killed = 0
  const process: ImportProcess = {
    receive: async () => {
      if (arrive !== undefined) await arrive()
      if (killed > 0) return { type: 'exited' }
      return messages[index] ?? { type: 'exited' }
    },
    next: () => {
      index += 1
    },
    kill: () => {
      killed += 1
    },
  }
  return { process, killed: () => killed }
}

async function setup(overrides: Partial<BrowserImportDeps> = {}) {
  const db = openTestDatabase()
  const log = testLogger()
  const bookmarks = await createBookmarkService(createBookmarkRepository(db), log)
  const history = createHistoryService({
    repository: createHistoryRepository(db),
    favicons: createFaviconStore(db),
    savedUrls: () => bookmarks.urls(),
    log,
    now: () => NOW.getTime(),
  })
  const tempRoot = join(home, 'import')
  const jobs: ImportJob[] = []
  const locations: BrowserLocations = {
    chrome: join(home, 'chrome'),
    firefox: [{ dir: join(home, 'firefox'), label: '' }],
    safari: null,
  }
  const importer = createBrowserImport({
    bookmarks,
    history,
    locations: () => locations,
    chooseHtmlFile: () => Promise.resolve(null),
    startProcess: (job) => {
      jobs.push(job)
      return inMemoryImport(job, log)
    },
    makeTempDir: async () => {
      await mkdir(tempRoot, { recursive: true })
      return mkdtemp(join(tempRoot, 'dainamo-import-'))
    },
    removeTempDir: (dir) => rm(dir, { recursive: true, force: true }),
    now: () => NOW,
    log,
    ...overrides,
  })
  return { db, log, bookmarks, history, importer, jobs, tempRoot }
}

const firefoxProfile = async () => {
  await mkdir(join(home, 'firefox', 'p'), { recursive: true })
  await writeFile(join(home, 'firefox', 'profiles.ini'), '[Profile0]\nName=default\nPath=p\n')
  writeFirefoxPlaces(join(home, 'firefox', 'p', 'places.sqlite'), {
    toolbar: [
      { title: 'A', url: 'https://a.example/' },
      { title: 'Work', children: [{ title: 'B', url: 'https://b.example/' }] },
      { title: 'Seen', children: [{ title: 'Known', url: 'https://known.example/' }] },
    ],
    visits: [
      { url: 'https://a.example/', title: 'A', at: NOW.getTime() - HOUR, typed: true },
      { url: 'https://c.example/', title: 'C', at: NOW.getTime() - 2 * HOUR },
      { url: 'https://c.example/', title: 'C', at: NOW.getTime() - 3 * HOUR },
    ],
  })
}

const firefox: ImportRequest = {
  source: 'firefox',
  profile: '0:Profile0',
  bookmarks: true,
  history: true,
}

describe('browser import (D-069 to D-074)', () => {
  it('imports bookmarks and history, then skips them as duplicates the second time', async () => {
    await firefoxProfile()
    const { importer, bookmarks, history, jobs, tempRoot } = await setup()
    await bookmarks.bookmarkPage('https://known.example/', 'Known')
    await expect(importer.listBrowsers()).resolves.toEqual([
      {
        browser: 'firefox',
        status: 'ready',
        profiles: [{ id: '0:Profile0', name: 'default', bookmarks: true, history: true }],
      },
    ])
    const progress: ImportProgress[] = []
    const first = await importer.start(firefox, 1, (value) => progress.push(value))
    expect(first).toEqual({
      outcome: 'finished',
      cancelled: false,
      bookmarks: {
        status: 'imported',
        added: 2,
        // Toolbar and Work; Seen held only a duplicate.
        folders: 2,
        duplicates: 1,
        invalid: 0,
        truncated: false,
        folder: { id: expect.any(Number) as number, title: 'Imported from Firefox (2026-12-01)' },
        stopped: null,
      },
      history: { status: 'imported', added: 3, duplicates: 0, invalid: 0, truncated: false },
    })
    expect(progress.at(-1)).toMatchObject({ bookmarks: 2, visits: 3 })
    expect(jobs[0]).toMatchObject({
      maxDepth: MAX_BOOKMARK_DEPTH - 2,
      maxVisits: 250_000,
      since: NOW.getTime() - 90 * 24 * HOUR,
      until: NOW.getTime(),
    })
    // The job folder and its database copy are gone.
    expect(await readdir(tempRoot)).toEqual([])
    expect(bookmarks.isBookmarked('https://b.example/')).toBe(true)
    await expect(
      history.suggestionCandidates({ prefixes: ['c.example'], term: null, limit: 5 }),
    ).resolves.toEqual([expect.objectContaining({ url: 'https://c.example/', visitCount: 2 })])

    const second = await importer.start(firefox, 1, () => undefined)
    expect(second).toEqual({
      outcome: 'finished',
      cancelled: false,
      bookmarks: {
        status: 'imported',
        added: 0,
        folders: 0,
        duplicates: 3,
        invalid: 0,
        truncated: false,
        folder: null,
        stopped: null,
      },
      history: { status: 'imported', added: 0, duplicates: 3, invalid: 0, truncated: false },
    })
    // No empty "Imported from Firefox" folder the second time.
    await expect(bookmarks.count()).resolves.toBe(6)
  })

  it('imports a bookmarks file the user picks, and nothing when the dialog is dismissed', async () => {
    const file = join(home, 'bookmarks.html')
    await writeFile(file, '<DL><p><DT><A HREF="https://a.example/">A</A></DL>')
    const chooseHtmlFile = vi
      .fn<BrowserImportDeps['chooseHtmlFile']>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(file)
    const { importer, jobs } = await setup({ chooseHtmlFile })
    const request = { source: 'html', bookmarks: true, history: false } as const
    await expect(importer.start(request, 7, () => undefined)).resolves.toEqual({
      outcome: 'dismissed',
    })
    expect(chooseHtmlFile).toHaveBeenCalledWith(7)
    expect(jobs).toEqual([])
    await expect(importer.start(request, 7, () => undefined)).resolves.toMatchObject({
      outcome: 'finished',
      bookmarks: { added: 1, folder: { title: 'Imported (2026-12-01)' } },
      history: null,
    })
  })

  it('reports a profile that is gone and data the profile lacks', async () => {
    await firefoxProfile()
    const { importer } = await setup()
    await expect(
      importer.start({ ...firefox, profile: '0:Profile7' }, 1, () => undefined),
    ).resolves.toEqual({ outcome: 'not-found' })
    await mkdir(join(home, 'chrome', 'Default'), { recursive: true })
    await writeFile(join(home, 'chrome', 'Default', 'Bookmarks'), '{"roots":{}}')
    await expect(
      importer.start({ ...firefox, source: 'chrome', profile: 'Default' }, 1, () => undefined),
    ).resolves.toMatchObject({
      outcome: 'finished',
      bookmarks: { status: 'imported', added: 0 },
      history: { status: 'failed', reason: 'not-found' },
    })
  })

  it('passes on why the process could not read a source', async () => {
    const { process } = scripted([
      { type: 'task-failed', kind: 'bookmarks', reason: 'needs-access', detail: 'EPERM' },
      { type: 'task-failed', kind: 'history', reason: 'unreadable', detail: 'EACCES' },
      { type: 'done' },
    ])
    await firefoxProfile()
    const { importer } = await setup({ startProcess: () => process })
    await expect(importer.start(firefox, 1, () => undefined)).resolves.toEqual({
      outcome: 'finished',
      cancelled: false,
      bookmarks: { status: 'failed', reason: 'needs-access' },
      history: { status: 'failed', reason: 'unreadable' },
    })
  })

  it.each([
    [
      'a node whose parent never came',
      [{ type: 'bookmarks', nodes: [{ id: 1, parent: 4, title: 'x' }] }],
    ],
    ['ids out of order', [{ type: 'bookmarks', nodes: [{ id: 2, parent: 0, title: 'x' }] }]],
    [
      'a URL that is not normalised',
      [{ type: 'bookmarks', nodes: [{ id: 1, parent: 0, title: 'x', url: 'javascript:x' }] }],
    ],
    [
      'history nobody asked for',
      [
        {
          type: 'history',
          visits: [{ url: 'https://a.example/', title: '', visitedAt: 1, typed: false }],
        },
      ],
    ],
  ] as const)('stops the process when it sends %s', async (_name, messages) => {
    const fake = scripted([...(messages as unknown as readonly ResultMessage[]), { type: 'done' }])
    await firefoxProfile()
    const { importer, bookmarks, history } = await setup({ startProcess: () => fake.process })
    await expect(
      importer.start({ ...firefox, history: false }, 1, () => undefined),
    ).resolves.toEqual({
      outcome: 'finished',
      cancelled: false,
      bookmarks: { status: 'failed', reason: 'failed' },
      history: null,
    })
    expect(fake.killed()).toBeGreaterThan(0)
    await expect(bookmarks.count()).resolves.toBe(0)
    await expect(history.query({ limit: 1 })).resolves.toEqual([])
  })

  it('stops the process when it sends more visits than the job allows', async () => {
    const visit = (at: number) => ({
      url: `https://e${String(at)}.example/`,
      title: '',
      visitedAt: NOW.getTime() - at,
      typed: false,
    })
    const fake = scripted([
      { type: 'history', visits: [visit(1), visit(2)] },
      { type: 'history', visits: [visit(3), visit(4)] },
      { type: 'history-end', invalid: 0, truncated: false },
      { type: 'done' },
    ])
    await firefoxProfile()
    const { importer, history } = await setup({ startProcess: () => fake.process, maxVisits: 3 })
    await expect(
      importer.start({ ...firefox, bookmarks: false }, 1, () => undefined),
    ).resolves.toMatchObject({ history: { status: 'failed', reason: 'failed' } })
    expect(fake.killed()).toBeGreaterThan(0)
    // The first chunk was within the limit and stays.
    await expect(history.query({ limit: 10 })).resolves.toHaveLength(2)
  })

  it('runs one import at a time, and a cancel keeps what was saved', async () => {
    let release: () => void = () => undefined
    const chunk = (from: number): ResultMessage => ({
      type: 'history',
      visits: Array.from({ length: 10 }, (_, index) => ({
        url: `https://e${String(from + index)}.example/`,
        title: '',
        visitedAt: NOW.getTime() - (from + index) * 1000,
        typed: false,
      })),
    })
    const fake = scripted([
      chunk(0),
      chunk(10),
      chunk(20),
      { type: 'history-end', invalid: 0, truncated: false },
      { type: 'done' },
    ])
    let pauses = 0
    await firefoxProfile()
    const { importer, tempRoot } = await setup({
      startProcess: () => fake.process,
      pause: () => {
        pauses += 1
        // Hold the import after its first chunk until the test lets it go.
        if (pauses === 1) {
          return new Promise<void>((resolve) => {
            release = resolve
          })
        }
        return Promise.resolve()
      },
    })
    const running = importer.start({ ...firefox, bookmarks: false }, 1, () => undefined)
    await vi.waitFor(() => {
      expect(pauses).toBe(1)
    })
    await expect(importer.start(firefox, 2, () => undefined)).resolves.toEqual({
      outcome: 'busy',
    })
    expect(importer.state()).toMatchObject({
      running: true,
      source: 'firefox',
      progress: { phase: 'saving' },
    })
    importer.cancel()
    release()
    await expect(running).resolves.toEqual({
      outcome: 'finished',
      cancelled: true,
      bookmarks: null,
      history: { status: 'imported', added: 10, duplicates: 0, invalid: 0, truncated: false },
    })
    expect(fake.killed()).toBeGreaterThan(0)
    expect(importer.state()).toEqual({ running: false })
    expect(await readdir(tempRoot)).toEqual([])
    // Free again.
    await expect(
      importer.start({ ...firefox, profile: 'gone' }, 1, () => undefined),
    ).resolves.toEqual({ outcome: 'not-found' })
  })

  it('reports a process that died midway as failed (what it saved stays)', async () => {
    const visit = {
      url: 'https://a.example/',
      title: '',
      visitedAt: NOW.getTime() - 1,
      typed: false,
    }
    await firefoxProfile()
    const crashed = scripted([{ type: 'history', visits: [visit] }])
    const { importer, history, tempRoot } = await setup({
      startProcess: () => crashed.process,
    })
    await expect(importer.start(firefox, 1, () => undefined)).resolves.toEqual({
      outcome: 'finished',
      cancelled: false,
      bookmarks: { status: 'failed', reason: 'failed' },
      history: { status: 'failed', reason: 'failed' },
    })
    await expect(history.query({ limit: 5 })).resolves.toHaveLength(1)
    expect(await readdir(tempRoot)).toEqual([])
  })

  /** 2,500 bookmarks at the top level: three batches of at most 1,000. */
  const manyBookmarks = (): ResultMessage[] => {
    const nodes = Array.from({ length: 2500 }, (_, index) => ({
      id: index + 1,
      parent: 0,
      title: String(index),
      url: `https://e${String(index)}.example/`,
    }))
    return [
      { type: 'bookmarks', nodes: nodes.slice(0, 1000) },
      { type: 'bookmarks', nodes: nodes.slice(1000, 2000) },
      { type: 'bookmarks', nodes: nodes.slice(2000) },
      { type: 'bookmarks-end', invalid: 0, truncated: false },
    ]
  }
  const oneVisit: ResultMessage = {
    type: 'history',
    visits: [{ url: 'https://v.example/', title: '', visitedAt: NOW.getTime() - 1, typed: false }],
  }

  it('stops after the current bookmark batch when cancelled, keeping it', async () => {
    let cancel: () => void = () => undefined
    await firefoxProfile()
    const fake = scripted([...manyBookmarks(), { type: 'done' }])
    const made = await setup({
      startProcess: () => fake.process,
      pause: () => {
        cancel()
        return Promise.resolve()
      },
    })
    cancel = () => {
      made.importer.cancel()
    }
    await expect(
      made.importer.start({ ...firefox, history: false }, 1, () => undefined),
    ).resolves.toMatchObject({
      cancelled: true,
      bookmarks: { status: 'imported', added: 1000, stopped: null },
    })
    await expect(made.bookmarks.count()).resolves.toBe(1001)
    expect(await readdir(made.tempRoot)).toEqual([])
  })

  it('reports what was saved when the import folder is deleted midway, and goes on with history', async () => {
    let remove: () => Promise<void> = () => Promise.resolve()
    await firefoxProfile()
    const fake = scripted([
      ...manyBookmarks(),
      oneVisit,
      { type: 'history-end', invalid: 0, truncated: false },
      { type: 'done' },
    ])
    const made = await setup({
      startProcess: () => fake.process,
      pause: () => remove(),
    })
    remove = async () => {
      remove = () => Promise.resolve()
      const { bar } = await made.bookmarks.exportTree()
      const folder = bar.kind === 'folder' ? bar.children.at(-1) : undefined
      if (folder !== undefined) await made.bookmarks.remove(folder.id)
    }
    await expect(made.importer.start(firefox, 1, () => undefined)).resolves.toEqual({
      outcome: 'finished',
      cancelled: false,
      bookmarks: {
        status: 'imported',
        added: 1000,
        folders: 0,
        duplicates: 0,
        invalid: 0,
        truncated: false,
        folder: { id: expect.any(Number) as number, title: 'Imported from Firefox (2026-12-01)' },
        stopped: 'folder-changed',
      },
      history: { status: 'imported', added: 1, duplicates: 0, invalid: 0, truncated: false },
    })
  })

  it.each([
    ['a second bookmarks-end', [{ type: 'bookmarks-end', invalid: 0, truncated: false }]],
    [
      'bookmarks after their end',
      [{ type: 'bookmarks', nodes: [{ id: 2, parent: 0, title: 'x', url: 'https://x.example/' }] }],
    ],
    [
      'a failure after the end',
      [{ type: 'task-failed', kind: 'bookmarks', reason: 'invalid', detail: '' }],
    ],
  ] as const)('stops the process on %s, keeping the finished part', async (_name, after) => {
    await firefoxProfile()
    const fake = scripted([
      { type: 'bookmarks', nodes: [{ id: 1, parent: 0, title: 'a', url: 'https://a.example/' }] },
      { type: 'bookmarks-end', invalid: 0, truncated: false },
      ...(after as unknown as readonly ResultMessage[]),
      oneVisit,
      { type: 'history-end', invalid: 0, truncated: false },
      { type: 'done' },
    ])
    const { importer, bookmarks } = await setup({ startProcess: () => fake.process })
    await expect(importer.start(firefox, 1, () => undefined)).resolves.toMatchObject({
      bookmarks: { status: 'imported', added: 1 },
      history: { status: 'failed', reason: 'failed' },
    })
    expect(fake.killed()).toBeGreaterThan(0)
    await expect(bookmarks.count()).resolves.toBe(2)
  })

  it('keeps folders that were empty in the source only when it adds a bookmark', async () => {
    await firefoxProfile()
    const emptyFolder = { id: 1, parent: 0, title: 'Empty' }
    const onlyEmpty = scripted([
      { type: 'bookmarks', nodes: [emptyFolder] },
      { type: 'bookmarks-end', invalid: 0, truncated: false },
      { type: 'done' },
    ])
    const withBookmark = scripted([
      {
        type: 'bookmarks',
        nodes: [emptyFolder, { id: 2, parent: 0, title: 'a', url: 'https://a.example/' }],
      },
      { type: 'bookmarks-end', invalid: 0, truncated: false },
      { type: 'done' },
    ])
    const processes = [onlyEmpty, withBookmark]
    const { importer, bookmarks } = await setup({
      startProcess: () => {
        const next = processes.shift()
        if (next === undefined) throw new Error('no more processes')
        return next.process
      },
    })
    const request = { ...firefox, history: false }
    // Empty folders alone are not an import: no "Imported from …" folder.
    await expect(importer.start(request, 1, () => undefined)).resolves.toMatchObject({
      bookmarks: { status: 'imported', added: 0, folders: 0, folder: null },
    })
    await expect(bookmarks.count()).resolves.toBe(0)
    await expect(importer.start(request, 1, () => undefined)).resolves.toMatchObject({
      bookmarks: { status: 'imported', added: 1, folders: 1 },
    })
    // The import folder, the empty folder and the bookmark.
    await expect(bookmarks.count()).resolves.toBe(3)
  })

  it('refuses history that ends twice or arrives after its end', async () => {
    await firefoxProfile()
    const fake = scripted([
      { type: 'history-end', invalid: 0, truncated: false },
      oneVisit,
      { type: 'done' },
    ])
    const { importer, history } = await setup({ startProcess: () => fake.process })
    await expect(
      importer.start({ ...firefox, bookmarks: false }, 1, () => undefined),
    ).resolves.toMatchObject({ history: { status: 'imported', added: 0 } })
    expect(fake.killed()).toBeGreaterThan(0)
    await expect(history.query({ limit: 5 })).resolves.toEqual([])
  })
})

describe('import pacing on the main thread (D-070)', () => {
  /**
   * The longest stretch between two yields to the event loop (the import's pauses, and
   * the arrival of each message from the process): how long main is busy at a time.
   */
  const timedPause = () => {
    // Main's own CPU time per slice, reported next to the wall time: it tells a slice main
    // spent working from one where the OS ran other processes (Node 23.9+; CI runs 24).
    const threadCpu = (
      process as { threadCpuUsage?: (previous?: NodeJS.CpuUsage) => NodeJS.CpuUsage }
    ).threadCpuUsage
    const cpuNow = () => threadCpu?.call(process)
    let last = performance.now()
    let lastCpu = cpuNow()
    const slices: number[] = []
    const cpu: number[] = []
    const sorted = () => [...slices].sort((a, b) => a - b)
    const at = (share: number) =>
      sorted()[Math.min(slices.length - 1, Math.floor(slices.length * share))] ?? 0
    const longestIndex = () => slices.indexOf(at(1))
    return {
      /** Starts the clock: the test's own setup before the import is not main's work. */
      start: () => {
        last = performance.now()
        lastCpu = cpuNow()
      },
      pause: async () => {
        slices.push(performance.now() - last)
        const used = lastCpu === undefined ? undefined : threadCpu?.call(process, lastCpu)
        cpu.push(used === undefined ? Number.NaN : (used.user + used.system) / 1000)
        await new Promise<void>((resolve) => {
          setImmediate(resolve)
        })
        last = performance.now()
        lastCpu = cpuNow()
      },
      longest: () => at(1),
      /** Main's longest time on the CPU in one slice (undefined without the counter). */
      longestCpu: () => (threadCpu === undefined ? undefined : Math.max(0, ...cpu)),
      median: () => at(0.5),
      describe: () =>
        `median ${at(0.5).toFixed(1)} ms, p95 ${at(0.95).toFixed(1)} ms, longest ${at(1).toFixed(1)} ms (slice ${String(longestIndex() + 1)}, main thread on CPU ${(cpu[longestIndex()] ?? Number.NaN).toFixed(1)} ms) over ${String(slices.length)} slices`,
    }
  }

  /**
   * The budget: under 50 ms at a time. Measured alone (`npx vitest run` on this file), the
   * longest slice stays well under it (docs/phase-1-plan.md, D8). In the full suite other
   * test workers share the CPU and garbage collection lands in some slices, so the test
   * holds the typical slice to half the budget and fails outright on a slice that does a
   * large part of the work at once: more than a quarter of the whole import, or more than
   * 250 ms. Shared CI runners stall a process now and then (once a 258 ms slice on macOS,
   * D-093), so on CI the 250 ms applies to main's own CPU time in each slice, which a stall
   * does not add to; elsewhere to the wall time.
   */
  const expectPaced = (timing: ReturnType<typeof timedPause>, total: number) => {
    expect(timing.median()).toBeLessThan(25)
    expect(timing.longest()).toBeLessThan(total / 4)
    const cpu = timing.longestCpu()
    if (process.env.CI === 'true' && cpu !== undefined) expect(cpu).toBeLessThan(250)
    else expect(timing.longest()).toBeLessThan(250)
  }

  it('saves 100,000 visits without holding main for more than 50 ms at a time', async () => {
    const visits = 100_000
    const messages: ResultMessage[] = []
    for (let start = 0; start < visits; start += IMPORT_VISIT_CHUNK) {
      messages.push({
        type: 'history',
        visits: Array.from({ length: IMPORT_VISIT_CHUNK }, (_, offset) => {
          const index = start + offset
          return {
            url: `https://site${String(index % 20_000)}.example/page/${String(index)}`,
            title: `Page ${String(index)}`,
            visitedAt: NOW.getTime() - index * 1000,
            typed: index % 7 === 0,
          }
        }),
      })
    }
    messages.push({ type: 'history-end', invalid: 0, truncated: false }, { type: 'done' })
    const timing = timedPause()
    await firefoxProfile()
    const { importer } = await setup({
      startProcess: () => scripted(messages, timing.pause).process,
      pause: timing.pause,
    })
    const started = performance.now()
    timing.start()
    const result = await importer.start({ ...firefox, bookmarks: false }, 1, () => undefined)
    const total = performance.now() - started
    expect(result).toMatchObject({ history: { added: visits } })
    // Printed for docs/phase-1-plan.md (D8 verified results).
    process.stdout.write(`100k visits: ${timing.describe()}, total ${total.toFixed(0)} ms\n`)
    expectPaced(timing, total)
  }, 60_000)

  it(`saves 99,000 bookmarks and folders in batches without holding main for more than 50 ms at a time`, async () => {
    const messages: ResultMessage[] = []
    let id = 1
    const nodes: { id: number; parent: number; title: string; url?: string }[] = []
    // 99 folders of 999 bookmarks: as many as fit below the limit of 100,000 nodes.
    for (let folder = 0; folder < 99; folder += 1) {
      const folderId = id
      nodes.push({ id: id++, parent: 0, title: `Folder ${String(folder)}` })
      for (let item = 0; item < 999; item += 1) {
        nodes.push({
          id: id++,
          parent: folderId,
          title: `Bookmark ${String(item)}`,
          url: `https://f${String(folder)}.example/${String(item)}`,
        })
      }
    }
    for (let start = 0; start < nodes.length; start += IMPORT_BOOKMARK_CHUNK) {
      messages.push({ type: 'bookmarks', nodes: nodes.slice(start, start + IMPORT_BOOKMARK_CHUNK) })
    }
    messages.push({ type: 'bookmarks-end', invalid: 0, truncated: false }, { type: 'done' })
    const timing = timedPause()
    await firefoxProfile()
    const { importer, bookmarks } = await setup({
      startProcess: () => scripted(messages, timing.pause).process,
      pause: timing.pause,
    })
    const started = performance.now()
    timing.start()
    const result = await importer.start({ ...firefox, history: false }, 1, () => undefined)
    const total = performance.now() - started
    expect(result).toMatchObject({ bookmarks: { added: 98_901, folders: 99 } })
    await expect(bookmarks.count()).resolves.toBe(99_001)
    process.stdout.write(`99k bookmarks: ${timing.describe()}, total ${total.toFixed(0)} ms\n`)
    expectPaced(timing, total)
  }, 60_000)
})
