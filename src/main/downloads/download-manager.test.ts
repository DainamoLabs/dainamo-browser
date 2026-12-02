import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DownloadEvent } from '@shared/ipc/contract'
import { createDownloadRepository, type DownloadRepository } from '../storage/download-repository'
import { openTestDatabase, testLogger } from '../storage/testing'
import {
  createDownloadManager,
  discardInterruptedDownloads,
  MAX_QUEUED_SAVE_DIALOGS,
  type DownloadItemLike,
  type DownloadManager,
  type DownloadManagerOptions,
} from './download-manager'
import { PARTIAL_SUFFIX } from './filename'

/** A stand-in for Electron's DownloadItem that writes where it was told to, when told to. */
class FakeItem extends EventEmitter {
  savePath = ''
  received = 0
  paused = false
  resumable = true
  cancelled = false

  constructor(
    readonly url: string,
    readonly filename: string,
    readonly total = 10,
  ) {
    super()
  }

  getURL = () => this.url
  getURLChain = () => [this.url]
  getFilename = () => this.filename
  getMimeType = () => 'application/octet-stream'
  getTotalBytes = () => this.total
  getReceivedBytes = () => this.received
  isPaused = () => this.paused
  canResume = () => this.resumable
  setSavePath = (path: string) => {
    this.savePath = path
  }
  pause = () => {
    this.paused = true
  }
  resume = () => {
    this.paused = false
  }
  cancel = () => {
    this.cancelled = true
    this.emit('done', {}, 'cancelled')
  }

  progress(bytes: number) {
    this.received = bytes
    this.emit('updated', {}, 'progressing')
  }

  async write(contents = 'partial') {
    await writeFile(this.savePath, contents)
  }

  async complete(contents = 'file contents') {
    await writeFile(this.savePath, contents)
    this.received = this.total
    this.emit('done', {}, 'completed')
  }

  async interrupt() {
    await writeFile(this.savePath, 'cut off')
    this.emit('done', {}, 'interrupted')
  }

  asItem(): DownloadItemLike {
    return this as unknown as DownloadItemLike
  }
}

let dir: string
let downloads: string
let pending: string
let repository: DownloadRepository
let manager: DownloadManager
let events: DownloadEvent[]
let ask: boolean
let chooseSavePath: ReturnType<typeof vi.fn<DownloadManagerOptions['chooseSavePath']>>
let allowed: boolean
let budgetAsked: { contentsId: number | undefined; url: string }[]
let log: ReturnType<typeof testLogger>
const showItemInFolder = vi.fn<(path: string) => void>()
const markDownloaded = vi.fn<DownloadManagerOptions['markDownloaded']>(() => Promise.resolve())

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

beforeEach(async () => {
  vi.clearAllMocks()
  dir = await mkdtemp(join(tmpdir(), 'dainamo-downloads-'))
  downloads = join(dir, 'Downloads')
  pending = join(dir, 'pending')
  await Promise.all([mkdir(downloads), mkdir(pending)])
  repository = createDownloadRepository(openTestDatabase())
  ask = false
  allowed = true
  budgetAsked = []
  log = testLogger()
  chooseSavePath = vi.fn<DownloadManagerOptions['chooseSavePath']>(() =>
    Promise.resolve(join(downloads, 'chosen.bin')),
  )
  events = []
  manager = createDownloadManager({
    repository,
    directory: () => downloads,
    askWhereToSave: () => ask,
    pendingDirectory: pending,
    chooseSavePath,
    // Tabs 1–99 are in window 1, 100 and up in window 2.
    windowOf: (contentsId) => (contentsId === undefined ? undefined : contentsId < 100 ? 1 : 2),
    allowDownload: (contentsId, url) => {
      budgetAsked.push({ contentsId, url })
      return allowed
    },
    markDownloaded,
    showItemInFolder,
    log,
    throttleMs: 0,
  })
  manager.onEvent((event) => events.push(event))
})

afterEach(async () => {
  await manager.dispose()
  await rm(dir, { recursive: true, force: true })
})

describe('download manager', () => {
  it('saves a sanitised, unique name in the downloads folder and lists it', async () => {
    await writeFile(join(downloads, 'evil.sh'), 'existing')
    const item = new FakeItem('https://user:pw@fixture.example/dl?x=1', '../../evil.sh')
    expect(manager.handle(item.asItem(), 7)).toBe(true)
    // Written under a partial name until it completes.
    expect(item.savePath).toBe(join(downloads, `evil (1).sh${PARTIAL_SUFFIX}`))
    await settle()
    expect(manager.summary()).toMatchObject({ active: 1, started: 1, totalBytes: 10 })

    item.progress(4)
    await settle()
    expect(manager.summary()).toMatchObject({ receivedBytes: 4 })
    await item.complete()
    // Moving the file to its name takes several file operations: wait for the result, not a
    // fixed time (slower on Windows CI runners).
    await vi.waitFor(() => {
      expect(events.at(-1)).toMatchObject({ kind: 'updated', download: { state: 'completed' } })
    }, 5_000)

    expect(log.error).not.toHaveBeenCalled()
    const [listed] = await manager.list()
    expect(listed).toMatchObject({
      url: 'https://fixture.example/dl?x=1',
      filename: 'evil (1).sh',
      state: 'completed',
      receivedBytes: 10,
      fileMissing: false,
    })
    expect(listed?.endedAt).not.toBeNull()
    expect(manager.summary()).toMatchObject({ active: 0, started: 1 })
    expect(await readFile(join(downloads, 'evil.sh'), 'utf8')).toBe('existing')
    expect(await readFile(join(downloads, 'evil (1).sh'), 'utf8')).toBe('file contents')
    expect(await readdir(downloads)).toEqual(['evil (1).sh', 'evil.sh'])
    // Marked as downloaded before it got its final name.
    expect(markDownloaded).toHaveBeenCalledWith(
      join(downloads, `evil (1).sh${PARTIAL_SUFFIX}`),
      'https://user:pw@fixture.example/dl?x=1',
    )
    expect(events.at(-1)).toMatchObject({ kind: 'updated', download: { state: 'completed' } })
  })

  it('refuses downloads over the budget before writing anything', () => {
    allowed = false
    const item = new FakeItem('https://a.example/f', 'a.txt')
    expect(manager.handle(item.asItem(), 1)).toBe(false)
    expect(item.savePath).toBe('')
    expect(manager.summary().started).toBe(0)
    expect(log.warn).toHaveBeenCalled()
    // The budget is asked about the URL the download started from, before any redirect.
    expect(budgetAsked).toEqual([{ contentsId: 1, url: 'https://a.example/f' }])
  })

  it('deletes the partial file of a download that does not complete', async () => {
    const item = new FakeItem('https://a.example/f', 'a.txt')
    manager.handle(item.asItem(), 1)
    await settle()
    await item.interrupt()
    await settle()
    expect(await readdir(downloads)).toEqual([])
    expect((await manager.list())[0]).toMatchObject({ state: 'interrupted' })
  })

  it('keeps a completed file it could not mark, and logs it', async () => {
    markDownloaded.mockRejectedValueOnce(new Error('xattr failed'))
    const item = new FakeItem('https://a.example/f', 'a.txt')
    manager.handle(item.asItem(), 1)
    await settle()
    await item.complete()
    await settle()
    expect(await readdir(downloads)).toEqual(['a.txt'])
    expect((await manager.list())[0]).toMatchObject({ state: 'completed' })
    expect(log.error).toHaveBeenCalledWith(
      'could not mark a download as coming from the internet',
      expect.anything(),
    )
  })

  it('never moves a finished download over a file that appeared meanwhile', async () => {
    const item = new FakeItem('https://a.example/f', 'a.txt')
    manager.handle(item.asItem(), 1)
    await settle()
    await writeFile(join(downloads, 'a.txt'), 'someone else')
    await item.complete('mine')
    await settle()
    expect(await readFile(join(downloads, 'a.txt'), 'utf8')).toBe('someone else')
    expect(await readFile(join(downloads, 'a (1).txt'), 'utf8')).toBe('mine')
    expect((await manager.list())[0]).toMatchObject({ filename: 'a (1).txt' })
  })

  it('gives concurrent downloads of the same name different paths', () => {
    const first = new FakeItem('https://a.example/f', 'report.pdf')
    const second = new FakeItem('https://a.example/f', 'report.pdf')
    manager.handle(first.asItem(), 1)
    manager.handle(second.asItem(), 1)
    expect(first.savePath).toBe(join(downloads, `report.pdf${PARTIAL_SUFFIX}`))
    expect(second.savePath).toBe(join(downloads, `report (1).pdf${PARTIAL_SUFFIX}`))
  })

  it('pauses, resumes and cancels downloads in progress only', async () => {
    const item = new FakeItem('https://a.example/f', 'big.iso', 0)
    manager.handle(item.asItem(), 1)
    await settle()
    const [{ id } = { id: 0 }] = await manager.list()
    expect(manager.summary()).toMatchObject({ indeterminate: true })

    expect(manager.pause(id)).toBe(true)
    expect(item.paused).toBe(true)
    expect((await manager.list())[0]).toMatchObject({ paused: true, canResume: true })
    expect(manager.resume(id)).toBe(true)
    expect(item.paused).toBe(false)

    expect(manager.cancel(id)).toBe(true)
    await settle()
    expect((await manager.list())[0]).toMatchObject({ state: 'cancelled' })
    expect(manager.cancel(id)).toBe(false)
    expect(manager.pause(id)).toBe(false)
    expect(manager.resume(id)).toBe(false)
    expect(manager.cancel(9999)).toBe(false)
  })

  it('shows only completed files in their folder, by the stored path', async () => {
    const item = new FakeItem('https://a.example/f', 'a.txt')
    manager.handle(item.asItem(), 1)
    await settle()
    const [{ id } = { id: 0 }] = await manager.list()
    await expect(manager.showInFolder(id)).resolves.toBeUndefined()
    await item.complete()
    await settle()
    await expect(manager.showInFolder(id)).resolves.toBe('shown')
    expect(showItemInFolder).toHaveBeenCalledWith(join(downloads, 'a.txt'))

    await rm(join(downloads, 'a.txt'))
    await expect(manager.showInFolder(id)).resolves.toBe('missing')
    expect((await manager.list())[0]).toMatchObject({ fileMissing: true })
    await expect(manager.showInFolder(id + 100)).resolves.toBeUndefined()
    expect(showItemInFolder).toHaveBeenCalledTimes(1)
  })

  it('removes finished downloads from the list, never ones in progress', async () => {
    const done = new FakeItem('https://a.example/1', 'one.txt')
    const running = new FakeItem('https://a.example/2', 'two.txt')
    manager.handle(done.asItem(), 1)
    manager.handle(running.asItem(), 1)
    await settle()
    await done.complete()
    await settle()
    const ids = Object.fromEntries((await manager.list()).map((d) => [d.filename, d.id]))
    await expect(manager.remove(ids['two.txt'] ?? 0)).resolves.toBe(false)
    await expect(manager.remove(ids['one.txt'] ?? 0)).resolves.toBe(true)
    expect(events.at(-1)).toEqual({ kind: 'removed', id: ids['one.txt'] })
    await manager.clear()
    expect((await manager.list()).map((d) => d.filename)).toEqual(['two.txt'])
    // The file itself stays.
    expect(await readdir(downloads)).toContain('one.txt')
  })

  describe('asking where to save', () => {
    beforeEach(() => {
      ask = true
    })

    it('downloads to a pending file and moves it where the user chose', async () => {
      const item = new FakeItem('https://a.example/f', 'report.pdf')
      manager.handle(item.asItem(), 7)
      expect(item.savePath.startsWith(pending)).toBe(true)
      await settle()
      expect(chooseSavePath).toHaveBeenCalledWith(7, join(downloads, 'report.pdf'))
      await item.complete('pdf bytes')
      await settle()
      expect(await readFile(join(downloads, 'chosen.bin'), 'utf8')).toBe('pdf bytes')
      expect(await readdir(pending)).toEqual([])
      expect((await manager.list())[0]).toMatchObject({
        filename: 'chosen.bin',
        state: 'completed',
      })
    })

    it('waits for the choice when the download finishes first', async () => {
      let answer: (path: string) => void = () => undefined
      chooseSavePath.mockImplementation(
        () =>
          new Promise((resolve) => {
            answer = resolve
          }),
      )
      const item = new FakeItem('https://a.example/f', 'x.txt')
      manager.handle(item.asItem(), 7)
      await item.complete('new')
      await settle()
      expect(await manager.list()).toEqual([])
      answer(join(downloads, 'picked.txt'))
      await settle()
      expect(await readFile(join(downloads, 'picked.txt'), 'utf8')).toBe('new')
      expect((await manager.list())[0]).toMatchObject({ filename: 'picked.txt' })
      expect(markDownloaded).toHaveBeenCalledTimes(1)
    })

    it('replaces a file only when the user chose it in the dialog (which confirmed it)', async () => {
      await writeFile(join(downloads, 'taken.txt'), 'old')
      chooseSavePath.mockResolvedValueOnce(join(downloads, 'taken.txt'))
      const item = new FakeItem('https://a.example/f', 'x.txt')
      manager.handle(item.asItem(), 7)
      await settle()
      await item.complete('new')
      await settle()
      expect(await readdir(downloads)).toEqual(['taken.txt'])
      expect(await readFile(join(downloads, 'taken.txt'), 'utf8')).toBe('new')
      expect((await manager.list())[0]).toMatchObject({ filename: 'taken.txt' })
    })

    it('does not replace a file that appeared after the user chose a free name', async () => {
      chooseSavePath.mockResolvedValueOnce(join(downloads, 'free.txt'))
      const item = new FakeItem('https://a.example/f', 'x.txt')
      manager.handle(item.asItem(), 7)
      await settle()
      await writeFile(join(downloads, 'free.txt'), 'someone else')
      await item.complete('new')
      await settle()
      expect(await readFile(join(downloads, 'free.txt'), 'utf8')).toBe('someone else')
      expect(await readFile(join(downloads, 'free (1).txt'), 'utf8')).toBe('new')
    })

    it('cancels the download when the user cancels the dialog, or a dialog is already open', async () => {
      chooseSavePath.mockResolvedValueOnce(null)
      chooseSavePath.mockRejectedValueOnce(new Error('a file dialog is already open'))
      const first = new FakeItem('https://a.example/1', 'a.txt')
      const second = new FakeItem('https://a.example/2', 'b.txt')
      manager.handle(first.asItem(), 7)
      manager.handle(second.asItem(), 7)
      await settle()
      expect(first.cancelled).toBe(true)
      expect(second.cancelled).toBe(true)
      expect(await manager.list()).toEqual([])
      expect(manager.summary().started).toBe(0)
    })

    it('asks one dialog at a time per window, and caps the dialogs waiting', async () => {
      const answers: ((path: string | null) => void)[] = []
      chooseSavePath.mockImplementation(
        () =>
          new Promise((resolve) => {
            answers.push(resolve)
          }),
      )
      const items = Array.from(
        { length: MAX_QUEUED_SAVE_DIALOGS + 1 },
        (_, i) => new FakeItem(`https://a.example/${i}`, `${i}.txt`),
      )
      const handled = items.map((item) => manager.handle(item.asItem(), 7))
      expect(handled).toEqual([...Array<boolean>(MAX_QUEUED_SAVE_DIALOGS).fill(true), false])
      // Another window asks at the same time.
      expect(manager.handle(new FakeItem('https://b.example/', 'b.txt').asItem(), 100)).toBe(true)
      await settle()
      expect(chooseSavePath.mock.calls.map(([contentsId]) => contentsId)).toEqual([7, 100])
      answers[0]?.(null)
      await settle()
      expect(chooseSavePath).toHaveBeenCalledTimes(3)
      for (const answer of answers) answer(null)
      await settle()
      // Window 1's queue has room again.
      expect(manager.handle(new FakeItem('https://a.example/x', 'x.txt').asItem(), 7)).toBe(true)
      await settle()
      for (const answer of answers) answer(null)
    })

    it('saves to the downloads folder when the tab has no window', () => {
      const item = new FakeItem('https://a.example/f', 'a.txt')
      manager.handle(item.asItem(), undefined)
      expect(item.savePath).toBe(join(downloads, `a.txt${PARTIAL_SUFFIX}`))
      expect(chooseSavePath).not.toHaveBeenCalled()
    })
  })

  it('cancels downloads in progress at quit and records them', async () => {
    const item = new FakeItem('https://a.example/f', 'a.txt')
    manager.handle(item.asItem(), 1)
    await settle()
    await item.write()
    await manager.dispose()
    expect(item.cancelled).toBe(true)
    await settle()
    expect((await repository.list(10))[0]).toMatchObject({ state: 'cancelled' })
    expect(await readdir(downloads)).toEqual([])
    expect(manager.handle(new FakeItem('https://a.example/g', 'b.txt').asItem(), 1)).toBe(false)
  })

  it('deletes partial files of downloads a crash cut off, never final names', async () => {
    await writeFile(join(downloads, 'a.txt'), 'complete file')
    await writeFile(join(downloads, `a.txt${PARTIAL_SUFFIX}`), 'cut off')
    await writeFile(join(downloads, `b.txt${PARTIAL_SUFFIX}`), 'cut off')
    await discardInterruptedDownloads([join(downloads, 'a.txt'), '', join(downloads, 'c.txt')], log)
    expect(await readdir(downloads)).toEqual(['a.txt', `b.txt${PARTIAL_SUFFIX}`])
  })
})
