import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { testLogger } from '../../storage/testing'
import type { FromSandbox, ImportJob, ResultMessage } from '../protocol'
import { inMemoryImport } from '../sandbox-testing'
import { firefoxBookmarks, firefoxVisits, UnexpectedSchemaError } from './browser-databases'
import { writeFirefoxPlaces } from './fixtures-testing'
import { serveImportPort, type PortLike } from './port-session'
import {
  loadSqlite,
  openSqliteDatabase,
  sqliteFile,
  SqliteMemoryError,
  SqliteOpenError,
  type SqlDatabase,
} from './sqlite'
import { openDiskDatabase, writeSqliteFile } from './sqlite-testing'

let dir: string
const open: SqlDatabase[] = []
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dainamo-sqlite-'))
})
afterEach(async () => {
  for (const db of open.splice(0)) db.close()
  await rm(dir, { recursive: true, force: true })
})

const read = async (path: string) => {
  const db = await openDiskDatabase(path)
  open.push(db)
  return db
}

const count = (db: SqlDatabase, sql: string) => {
  for (const row of db.rows(sql)) return Number(row.n)
  return -1
}

const NOW = Date.UTC(2026, 11, 1, 12)
const range = { since: 0, until: NOW, limit: 100 }
let names = 0
const nextName = () => {
  names += 1
  return `/sqlite-test-${String(names)}.db`
}

describe('SQLite in the import sandbox (D-088)', () => {
  it('replays a write-ahead log a running browser has not checkpointed', async () => {
    const path = join(dir, 'places.sqlite')
    const close = writeFirefoxPlaces(
      path,
      { visits: [{ url: 'https://wal.example/', title: 'In the WAL', at: NOW - 1000 }] },
      { wal: true },
    )
    try {
      const db = await read(path)
      expect([...firefoxVisits(db, range)].map((visit) => visit.url)).toEqual([
        'https://wal.example/',
      ])
    } finally {
      close()
    }
  })

  it('rolls back a hot journal: a write in progress is not read', async () => {
    const path = join(dir, 'History')
    const writer = new DatabaseSync(path)
    try {
      writer.exec('PRAGMA journal_mode = DELETE; PRAGMA cache_size = 2; CREATE TABLE t (x)')
      const insert = writer.prepare('INSERT INTO t VALUES (?)')
      // One transaction: 200 separate commits flush the journal and the file 200 times,
      // which took over 5 s on a Windows CI runner.
      writer.exec('BEGIN')
      for (let index = 0; index < 200; index += 1) insert.run(`${'a'.repeat(500)}${String(index)}`)
      writer.exec('COMMIT')
      // Large enough to spill to the file before it commits: the database is torn, the
      // journal holds the pages as they were.
      writer.exec('BEGIN')
      writer.exec("UPDATE t SET x = 'changed' || x")
      for (let index = 0; index < 200; index += 1) insert.run(`${'b'.repeat(500)}${String(index)}`)
      const torn = join(dir, 'Torn')
      await copyFile(`${path}-journal`, `${torn}-journal`)
      await copyFile(path, torn)
      const db = await read(torn)
      expect(count(db, 'SELECT count(*) AS n FROM t')).toBe(200)
      expect(count(db, "SELECT count(*) AS n FROM t WHERE x LIKE 'changed%'")).toBe(0)
      writer.exec('ROLLBACK')
    } finally {
      writer.close()
    }
  })

  it('opens read-only: no write reaches even its in-memory copy', async () => {
    const path = join(dir, 'places.sqlite')
    writeFirefoxPlaces(path, {})
    const db = await read(path)
    expect(() => [...db.rows('CREATE TABLE t (a)')]).toThrow(/readonly|query_only|prohibited/i)
    expect(() => [...db.rows("ATTACH DATABASE '/other.db' AS other")]).toThrow()
  })

  it('refuses bytes that are not a database', async () => {
    const sqlite3 = await loadSqlite()
    const name = nextName()
    await writeSqliteFile(name, new TextEncoder().encode('not a database at all '.repeat(200)))
    expect(() => openSqliteDatabase(sqlite3, name)).toThrow(SqliteOpenError)
  })

  it('reports a database too large for its memory instead of crashing', async () => {
    const sqlite3 = await loadSqlite()
    // More than WebAssembly's 4 GB address space.
    expect(() => sqliteFile(sqlite3, nextName(), 5 * 1024 * 1024 * 1024)).toThrow(SqliteMemoryError)
  })

  it('takes bytes as announced only', async () => {
    const sqlite3 = await loadSqlite()
    const file = sqliteFile(sqlite3, nextName(), 4)
    file.write(new Uint8Array(3))
    expect(() => {
      file.write(new Uint8Array(2))
    }).toThrow(RangeError)
    expect(() => {
      file.finish()
    }).toThrow(RangeError)
    file.discard()
  })

  it('survives damaged databases: only its own errors, never a hang or a crash', async () => {
    const path = join(dir, 'places.sqlite')
    writeFirefoxPlaces(path, {
      toolbar: Array.from({ length: 40 }, (_, index) => ({
        title: `B${String(index)}`,
        url: `https://b${String(index)}.example/`,
      })),
      visits: Array.from({ length: 200 }, (_, index) => ({
        url: `https://v${String(index)}.example/`,
        title: `Visit ${String(index)}`,
        at: NOW - index * 1000,
      })),
    })
    const original = new Uint8Array(await readFile(path))
    const sqlite3 = await loadSqlite()
    // A fixed seed: the same damaged files on every run.
    let seed = 0x5eed
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31
      return seed / 2 ** 31
    }
    const outcomes = new Map<string, number>()
    for (let round = 0; round < 300; round += 1) {
      const bytes = original.slice()
      const flips = 1 + Math.floor(random() * 40)
      for (let flip = 0; flip < flips; flip += 1) {
        // Mostly the header and the first pages, where the structure is.
        const at = Math.floor(random() ** 2 * bytes.length)
        bytes[at] = Math.floor(random() * 256)
      }
      const name = nextName()
      await writeSqliteFile(name, round % 7 === 0 ? bytes.subarray(0, at(bytes)) : bytes)
      let outcome = 'read'
      try {
        const db = openSqliteDatabase(sqlite3, name)
        try {
          firefoxBookmarks(db, { maxItems: 1000, maxDepth: 18 })
          expect([...firefoxVisits(db, range)].length).toBeLessThanOrEqual(range.limit)
        } finally {
          db.close()
        }
      } catch (error) {
        if (
          !(error instanceof SqliteOpenError) &&
          !(error instanceof UnexpectedSchemaError) &&
          !(error instanceof Error && error.name === 'SQLite3Error')
        )
          throw error
        outcome = error instanceof Error ? error.name : 'error'
      }
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1)
    }
    // Some damage is noticed, some is not (a changed title still reads).
    expect(outcomes.get('read')).toBeGreaterThan(0)
    expect([...outcomes.keys()].length).toBeGreaterThan(1)

    function at(bytes: Uint8Array) {
      return Math.floor(random() * bytes.length)
    }
  })
})

describe('reading a database through main and the sandbox (D-087)', () => {
  const job = (path: string, tempDir: string): ImportJob => ({
    tasks: [{ kind: 'history', format: 'firefox-places', path }],
    tempDir,
    maxItems: 100,
    maxDepth: 18,
    maxVisits: 100,
    since: 0,
    until: NOW,
  })

  const run = async (value: ImportJob, options: Parameters<typeof inMemoryImport>[2] = {}) => {
    const process = inMemoryImport(value, testLogger(), options)
    const messages: (ResultMessage | { type: 'exited' })[] = []
    try {
      for (;;) {
        const message = await process.receive()
        messages.push(message)
        if (message.type === 'done' || message.type === 'exited') break
        process.next()
      }
    } finally {
      process.kill()
    }
    return messages
  }

  it('asks once more for a copy that was torn, then gives up', async () => {
    const path = join(dir, 'places.sqlite')
    writeFirefoxPlaces(path, {
      visits: [{ url: 'https://a.example/', title: 'A', at: NOW - 1000 }],
    })
    const temp = join(dir, 'job')
    await mkdir(temp)
    let copies = 0
    const reads: FromSandbox[] = []
    const spy = (port: PortLike): PortLike => ({
      get onmessage() {
        return port.onmessage
      },
      set onmessage(listener) {
        port.onmessage = listener
      },
      postMessage(message) {
        if (message.type === 'read') reads.push(message)
        port.postMessage(message)
      },
      close: () => {
        port.close()
      },
    })
    // The first copy catches the browser mid-write: its header is garbage.
    const tornOnce = async (from: string, to: string, mode: number) => {
      copies += 1
      if (copies === 1) await writeFile(to, 'torn '.repeat(1000))
      else await copyFile(from, to, mode)
    }
    const messages = await run(job(path, temp), {
      copy: tornOnce,
      serve: (port) => {
        serveImportPort(spy(port))
      },
    })
    expect(messages.map((message) => message.type)).toEqual(['history', 'history-end', 'done'])
    expect(reads).toEqual([
      { type: 'read', source: 0, again: false },
      { type: 'read', source: 0, again: true },
    ])
    expect(await readdir(temp)).toEqual([])

    copies = 0
    const alwaysTorn = async (_from: string, to: string) => {
      copies += 1
      await writeFile(to, 'torn '.repeat(1000))
    }
    expect(await run(job(path, temp), { copy: alwaysTorn })).toEqual([
      expect.objectContaining({ type: 'task-failed', reason: 'invalid' }),
      { type: 'done' },
    ])
    expect(copies).toBe(2)
    expect(await readdir(temp)).toEqual([])
  })
})
