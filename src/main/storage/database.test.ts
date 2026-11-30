import {
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
  closeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultSettings } from '@shared/settings/schema'
import { openDatabase } from './database'
import { DatabaseTooNewError, schemaVersion } from './migrate'
import { MIGRATIONS } from './migrations'
import { openProfileStorage, profileDatabasePath } from './profile'
import { testLogger } from './testing'

const dirs: string[] = []
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'dainamo-db-test-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const open = (path: string, log = testLogger(), now?: () => number) =>
  openDatabase({ path, migrations: MIGRATIONS, log, ...(now ? { now } : {}) }, (db) => db)

describe('openDatabase', () => {
  it('creates a migrated WAL database with foreign keys on', async () => {
    const path = join(tempDir(), 'profile', 'dainamo.db')
    const db = await open(path)
    expect(schemaVersion(db)).toBe(MIGRATIONS.length)
    expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' })
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
    db.close()
    expect(existsSync(path)).toBe(true)
  })

  it('reopens an existing database without migrating it again', async () => {
    const path = join(tempDir(), 'dainamo.db')
    ;(await open(path)).close()
    const log = testLogger()
    ;(await open(path, log)).close()
    expect(log.info).not.toHaveBeenCalled()
  })

  it('moves an unreadable file aside and starts fresh, with no stale companions', async () => {
    const dir = tempDir()
    const path = join(dir, 'dainamo.db')
    const garbage = 'this is not an SQLite database, just some bytes'.repeat(100)
    writeFileSync(path, garbage)
    writeFileSync(`${path}-wal`, 'wal')
    writeFileSync(`${path}-journal`, 'journal')
    const log = testLogger()
    const db = await open(path, log, () => 1234)
    expect(schemaVersion(db)).toBe(MIGRATIONS.length)
    db.close()
    expect(readFileSync(join(dir, 'dainamo.db.corrupt-1234'), 'utf8')).toBe(garbage)
    // SQLite itself may delete companions it can't use; either way none survive next to
    // the fresh database, where a stale journal could be replayed into it.
    expect(existsSync(`${path}-journal`)).toBe(false)
    expect(readdirSync(dir).filter((f) => f.startsWith('dainamo.db-'))).toEqual([])
    expect(log.error).toHaveBeenCalledWith(
      expect.stringContaining('unreadable'),
      expect.objectContaining({ aside: join(dir, 'dainamo.db.corrupt-1234') }),
    )
  })

  it('leaves a database from a newer version byte-for-byte untouched', async () => {
    const dir = tempDir()
    const path = join(dir, 'dainamo.db')
    const future = new DatabaseSync(path)
    future.exec('CREATE TABLE future (x); PRAGMA user_version = 99')
    future.close()
    const before = readFileSync(path)
    await expect(open(path)).rejects.toThrow(DatabaseTooNewError)
    expect(readFileSync(path).equals(before)).toBe(true)
    expect(readdirSync(dir)).toEqual(['dainamo.db'])
  })

  it('does not treat other errors from init as corruption', async () => {
    const path = join(tempDir(), 'dainamo.db')
    await expect(
      openDatabase({ path, migrations: MIGRATIONS, log: testLogger() }, () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(readdirSync(join(path, '..'))).not.toContainEqual(expect.stringContaining('corrupt'))
  })
})

describe('openProfileStorage', () => {
  it('recovers from corruption behind a readable header', async () => {
    const userData = tempDir()
    const path = profileDatabasePath(userData)
    const storage = await openProfileStorage(userData, testLogger())
    await storage.settings.set('search.engine', { kind: 'preset', id: 'google' })
    for (let n = 0; n < 50; n += 1) {
      await storage.favicons.saveIcon(`https://${n}.example/i.png`, {
        mimeType: 'image/png',
        data: new Uint8Array(4096).fill(n),
      })
      await storage.favicons.linkPage(`https://${n}.example/`, `https://${n}.example/i.png`)
    }
    storage.close()

    // Smash the favicon table's root page: the header, schema and settings stay readable.
    const probe = new DatabaseSync(path)
    const { rootpage } = probe
      .prepare("SELECT rootpage FROM sqlite_master WHERE name = 'favicon_images'")
      .get() as { rootpage: number }
    const { page_size } = probe.prepare('PRAGMA page_size').get() as { page_size: number }
    probe.close()
    const fd = openSync(path, 'r+')
    writeSync(fd, Buffer.alloc(page_size, 0xa5), 0, page_size, (rootpage - 1) * page_size)
    closeSync(fd)

    const log = testLogger()
    const recovered = await openProfileStorage(userData, log)
    expect(recovered.settings.current()).toEqual(defaultSettings())
    recovered.close()
    expect(readdirSync(join(userData, 'profile')).some((f) => f.includes('.corrupt-'))).toBe(true)
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('unreadable'), expect.anything())
  })
})
