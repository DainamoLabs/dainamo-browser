import { execFileSync } from 'node:child_process'
import {
  appendFile,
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
import { writeFirefoxPlaces } from './sandbox/fixtures-testing'
import {
  copyDatabase,
  failureOf,
  ImportReadError,
  openFileSource,
  type SourceStream,
} from './source-files'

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

/** Every byte of a stream, per part, in chunks of `chunk` bytes; then closes it. */
const drain = async (source: SourceStream, chunk = 7) => {
  const all: number[] = []
  const sizes: number[] = []
  try {
    for await (const bytes of source.chunks(chunk)) {
      sizes.push(bytes.byteLength)
      all.push(...bytes)
    }
  } finally {
    await source.close()
  }
  return { bytes: new Uint8Array(all), sizes }
}

describe('reading other browsers’ files in main (D-071, D-087)', () => {
  it('names what went wrong in terms the page explains', () => {
    expect(failureOf({ code: 'ENOENT' })).toBe('not-found')
    // macOS privacy protection (TCC): Full Disk Access is missing.
    expect(failureOf({ code: 'EPERM' })).toBe('needs-access')
    expect(failureOf({ code: 'EACCES' })).toBe('unreadable')
    expect(failureOf({ code: 'EBUSY' })).toBe('unreadable')
    expect(failureOf(new ImportReadError('too-large', 'x'))).toBe('too-large')
    expect(failureOf(new Error('x'))).toBe('failed')
  })

  it('reads regular files within the limit only, in chunks of the size asked', async () => {
    const file = join(dir, 'Bookmarks')
    await writeFile(file, 'x'.repeat(100))
    const source = await openFileSource(file, 100)
    expect(source.parts).toEqual([{ part: 'file', size: 100 }])
    const { bytes, sizes } = await drain(source, 30)
    expect(sizes).toEqual([30, 30, 30, 10])
    expect(new TextDecoder().decode(bytes)).toBe('x'.repeat(100))
    expect(await reasonOf(openFileSource(file, 99))).toBe('too-large')
    expect(await reasonOf(openFileSource(join(dir, 'missing'), 100))).toBe('not-found')
    expect(await reasonOf(openFileSource(dir, 100))).toBe('invalid')
  })

  it('refuses a file that grows or shrinks while it is read', async () => {
    const file = join(dir, 'Bookmarks')
    await writeFile(file, 'x'.repeat(20))
    const growing = await openFileSource(file, 100)
    await appendFile(file, 'more')
    expect(await reasonOf(drain(growing))).toBe('unreadable')
    await writeFile(file, 'x'.repeat(20))
    const shrinking = await openFileSource(file, 100)
    await writeFile(file, 'x')
    expect(await reasonOf(drain(shrinking))).toBe('unreadable')
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports a file it may not read',
    async () => {
      const file = join(dir, 'Bookmarks')
      await writeFile(file, '{}')
      await chmod(file, 0)
      expect(await reasonOf(openFileSource(file, 100))).toBe('unreadable')
      expect(await reasonOf(copyDatabase(file, temp, 100))).toBe('unreadable')
    },
  )

  it.skipIf(process.platform === 'win32')(
    'refuses a FIFO instead of waiting for a writer',
    async () => {
      const fifo = join(dir, 'pipe')
      execFileSync('mkfifo', [fifo])
      expect(await reasonOf(openFileSource(fifo, 100))).toBe('invalid')
      expect(await reasonOf(copyDatabase(fifo, temp, 100))).toBe('invalid')
    },
    2000,
  )

  it('copies a database with its write-ahead log, sends the copies, and deletes them', async () => {
    const places = join(dir, 'places.sqlite')
    // Firefox still running: the bookmarks are only in places.sqlite-wal.
    const close = writeFirefoxPlaces(
      places,
      { toolbar: [{ title: 'A', url: 'https://a.example/' }] },
      { wal: true },
    )
    try {
      const wal = await readFile(`${places}-wal`)
      expect(wal.byteLength).toBeGreaterThan(0)
      const before = await readFile(places)
      const copied = await copyDatabase(places, temp, 10 * 1024 * 1024)
      expect(copied.parts).toEqual([
        { part: 'database', size: before.byteLength },
        { part: 'wal', size: wal.byteLength },
      ])
      expect(await readdir(temp)).toHaveLength(2)
      const { bytes } = await drain(copied, 4096)
      expect(Buffer.from(bytes)).toEqual(Buffer.concat([before, wal]))
      expect(await readdir(temp)).toEqual([])
      // The original was only read.
      expect(await readFile(places)).toEqual(before)
    } finally {
      close()
    }
  })

  it('refuses databases past the limit and missing ones', async () => {
    const places = join(dir, 'places.sqlite')
    writeFirefoxPlaces(places, {})
    expect(await reasonOf(copyDatabase(places, temp, 1024))).toBe('too-large')
    expect(await reasonOf(copyDatabase(join(dir, 'none'), temp, 1024))).toBe('not-found')
    expect(await readdir(temp)).toEqual([])
  })

  it('copies the side files before the database; empty ones are left out', async () => {
    const history = join(dir, 'History')
    writeFirefoxPlaces(history, { toolbar: [{ title: 'A', url: 'https://a.example/' }] })
    // Chrome keeps a rollback journal; an empty one marks no transaction in progress.
    await writeFile(`${history}-journal`, '')
    await writeFile(`${history}-wal`, '')
    const order: string[] = []
    const copy = async (from: string, to: string, mode: number) => {
      order.push(from.slice(history.length) || 'db')
      await copyFile(from, to, mode)
    }
    const plain = await copyDatabase(history, temp, 10 * 1024 * 1024, copy)
    expect(order).toEqual(['db'])
    expect(plain.parts.map((part) => part.part)).toEqual(['database'])
    await plain.close()
    await writeFile(`${history}-journal`, 'x')
    order.length = 0
    const journalled = await copyDatabase(history, temp, 10 * 1024 * 1024, copy)
    expect(order).toEqual(['-journal', 'db'])
    expect(journalled.parts).toEqual([
      { part: 'database', size: (await stat(history)).size },
      { part: 'journal', size: 1 },
    ])
    await journalled.close()
    expect(await readdir(temp)).toEqual([])
  })

  it('removes what it copied when a copy fails', async () => {
    const places = join(dir, 'places.sqlite')
    writeFirefoxPlaces(places, {})
    await writeFile(`${places}-wal`, 'wal')
    const failing = async (from: string, to: string, mode: number) => {
      if (from === places) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      await copyFile(from, to, mode)
    }
    expect(await reasonOf(copyDatabase(places, temp, 1024 * 1024, failing))).toBe('unreadable')
    expect(await readdir(temp)).toEqual([])
  })
})
