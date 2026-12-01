import { execFileSync } from 'node:child_process'
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeFirefoxPlaces } from './fixtures-testing'
import { copyDatabase, failureOf, ImportReadError, readSourceFile } from './source-files'

let dir: string
let temp: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dainamo-source-'))
  temp = join(dir, 'job')
  await mkdir(temp)
})
afterEach(async () => {
  await chmod(dir, 0o755).catch(() => undefined)
  await rm(dir, { recursive: true, force: true })
})

const reasonOf = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    if (error instanceof ImportReadError) return error.reason
    throw error
  }
  return 'ok'
}

describe('reading other browsers’ files (D-071)', () => {
  it('names what went wrong in terms the page explains', () => {
    expect(failureOf({ code: 'ENOENT' })).toBe('not-found')
    // macOS privacy protection (TCC): Full Disk Access is missing.
    expect(failureOf({ code: 'EPERM' })).toBe('needs-access')
    expect(failureOf({ code: 'EACCES' })).toBe('unreadable')
    expect(failureOf({ code: 'EBUSY' })).toBe('unreadable')
    expect(failureOf(new Error('x'))).toBe('failed')
  })

  it('reads regular files within the limit only', async () => {
    const file = join(dir, 'Bookmarks')
    await writeFile(file, 'x'.repeat(100))
    await expect(readSourceFile(file, 100)).resolves.toHaveLength(100)
    expect(await reasonOf(readSourceFile(file, 99))).toBe('too-large')
    expect(await reasonOf(readSourceFile(join(dir, 'missing'), 100))).toBe('not-found')
    expect(await reasonOf(readSourceFile(dir, 100))).toBe('invalid')
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports a file it may not read',
    async () => {
      const file = join(dir, 'Bookmarks')
      await writeFile(file, '{}')
      await chmod(file, 0)
      expect(await reasonOf(readSourceFile(file, 100))).toBe('unreadable')
      expect(await reasonOf(copyDatabase(file, temp, 100))).toBe('unreadable')
    },
  )

  it.skipIf(process.platform === 'win32')(
    'refuses a FIFO instead of waiting for a writer',
    async () => {
      const fifo = join(dir, 'pipe')
      execFileSync('mkfifo', [fifo])
      expect(await reasonOf(readSourceFile(fifo, 100))).toBe('invalid')
      expect(await reasonOf(copyDatabase(fifo, temp, 100))).toBe('invalid')
    },
    2000,
  )

  it('copies a database with its write-ahead log, opens the copy read-only, and deletes it', async () => {
    const places = join(dir, 'places.sqlite')
    // Firefox still running: the bookmarks are only in places.sqlite-wal.
    const close = writeFirefoxPlaces(
      places,
      { toolbar: [{ title: 'A', url: 'https://a.example/' }] },
      { wal: true },
    )
    try {
      expect((await stat(`${places}-wal`)).size).toBeGreaterThan(0)
      const before = await readFile(places)
      const copied = await copyDatabase(places, temp, 10 * 1024 * 1024)
      const row = copied.db.prepare("SELECT title FROM moz_bookmarks WHERE title = 'A'").get() as
        { title: string } | undefined
      expect(row?.title).toBe('A')
      expect(() => {
        copied.db.exec('CREATE TABLE t (a)')
      }).toThrow(/readonly/i)
      await copied.close()
      expect(await readdir(temp)).toEqual([])
      // The original was only read.
      expect(await readFile(places)).toEqual(before)
    } finally {
      close()
    }
  })

  it('refuses databases past the limit and files that are not databases', async () => {
    const places = join(dir, 'places.sqlite')
    writeFirefoxPlaces(places, {})
    expect(await reasonOf(copyDatabase(places, temp, 1024))).toBe('too-large')
    const garbage = join(dir, 'History')
    await writeFile(garbage, 'not a database at all, just text '.repeat(200))
    expect(await reasonOf(copyDatabase(garbage, temp, 1024 * 1024))).toBe('invalid')
    expect(await reasonOf(copyDatabase(join(dir, 'none'), temp, 1024))).toBe('not-found')
    expect(await readdir(temp)).toEqual([])
  })

  it('copies the side files before the database, and a journal with it', async () => {
    const history = join(dir, 'History')
    writeFirefoxPlaces(history, { toolbar: [{ title: 'A', url: 'https://a.example/' }] })
    // Chrome keeps a rollback journal; an empty one marks no transaction in progress.
    await writeFile(`${history}-journal`, '')
    await writeFile(`${history}-wal`, '')
    const order: string[] = []
    const copied = await copyDatabase(history, temp, 10 * 1024 * 1024, async (from, to, mode) => {
      order.push(from.slice(history.length) || 'db')
      await copyFile(from, to, mode)
    })
    // Empty side files are left out; a non-empty journal goes before the database.
    expect(order).toEqual(['db'])
    await copied.close()
    await writeFile(`${history}-journal`, 'x')
    order.length = 0
    const journalled = await copyDatabase(
      history,
      temp,
      10 * 1024 * 1024,
      async (from, to, mode) => {
        order.push(from.slice(history.length) || 'db')
        await copyFile(from, to, mode)
      },
    )
    expect(order).toEqual(['-journal', 'db'])
    // Opened through the journal, the copy still refuses writes.
    expect(() => {
      journalled.db.exec('CREATE TABLE t (a)')
    }).toThrow(/readonly|query_only|prohibited/i)
    await journalled.close()
    expect(await readdir(temp)).toEqual([])
  })

  it('copies a database once more when the first copy was torn, then gives up', async () => {
    const places = join(dir, 'places.sqlite')
    writeFirefoxPlaces(places, { toolbar: [{ title: 'A', url: 'https://a.example/' }] })
    let copies = 0
    // The first copy catches the browser mid-write: its header is garbage.
    const tornOnce = async (from: string, to: string, mode: number) => {
      copies += 1
      if (copies === 1) await writeFile(to, 'torn '.repeat(1000))
      else await copyFile(from, to, mode)
    }
    const copied = await copyDatabase(places, temp, 10 * 1024 * 1024, tornOnce)
    expect(copies).toBe(2)
    expect(copied.db.prepare('SELECT count(*) AS n FROM moz_bookmarks').get()).toBeDefined()
    await copied.close()
    copies = 0
    const alwaysTorn = async (_from: string, to: string) => {
      copies += 1
      await writeFile(to, 'torn '.repeat(1000))
    }
    expect(await reasonOf(copyDatabase(places, temp, 10 * 1024 * 1024, alwaysTorn))).toBe('invalid')
    expect(copies).toBe(2)
    expect(await readdir(temp)).toEqual([])
  })
})
