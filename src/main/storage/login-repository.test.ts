import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_NEVER_SAVED_SITES } from '@shared/passwords'
import { describe, expect, it } from 'vitest'
import { openDatabase } from './database'
import { createLoginRepository } from './login-repository'
import { MIGRATIONS } from './migrations'
import { openTestDatabase, testLogger } from './testing'

const bytes = (text: string) => new TextEncoder().encode(text)
const text = (data: Uint8Array) => new TextDecoder().decode(data)

describe('login repository (migration 012, D-104)', () => {
  it('stores encrypted blobs, by origin, most recently used first', async () => {
    const repository = createLoginRepository(openTestDatabase())
    const [a, b, c] = await repository.insert([
      {
        origin: 'https://a.example',
        usernameEncrypted: bytes('u1'),
        passwordEncrypted: bytes('p1'),
        createdAt: 1,
        updatedAt: 1,
      },
      {
        origin: 'https://a.example',
        usernameEncrypted: bytes('u2'),
        passwordEncrypted: bytes('p2'),
        createdAt: 2,
        updatedAt: 2,
      },
      {
        origin: 'https://b.example:8443',
        usernameEncrypted: bytes('u3'),
        passwordEncrypted: bytes('p3'),
        createdAt: 3,
        updatedAt: 3,
      },
    ])
    expect(await repository.count()).toBe(3)
    expect((await repository.origins()).sort()).toEqual([
      'https://a.example',
      'https://b.example:8443',
    ])
    expect(await repository.markUsed(a ?? -1, 50)).toBe(true)
    const rows = await repository.forOrigin('https://a.example')
    expect(rows.map((row) => row.id)).toEqual([a, b])
    expect(rows[0]).toMatchObject({ lastUsedAt: 50, timesUsed: 1 })
    expect(text(rows[0]?.passwordEncrypted ?? new Uint8Array())).toBe('p1')
    // Exact origins only.
    expect(await repository.forOrigin('http://a.example')).toEqual([])
    expect(await repository.forOrigin('https://b.example')).toEqual([])

    expect(await repository.update(c ?? -1, { passwordEncrypted: bytes('p3b'), at: 9 })).toBe(true)
    const updated = await repository.get(c ?? -1)
    expect(updated).toMatchObject({ updatedAt: 9, createdAt: 3 })
    expect(text(updated?.usernameEncrypted ?? new Uint8Array())).toBe('u3')
    expect(text(updated?.passwordEncrypted ?? new Uint8Array())).toBe('p3b')

    expect(await repository.remove(c ?? -1)).toBe(true)
    expect(await repository.remove(c ?? -1)).toBe(false)
    expect(await repository.update(c ?? -1, { passwordEncrypted: bytes('x'), at: 10 })).toBe(false)
    expect(await repository.markUsed(c ?? -1, 10)).toBe(false)
    expect(await repository.origins()).toEqual(['https://a.example'])
  })

  it('keeps a bounded "never saved" list', async () => {
    const db = openTestDatabase()
    const repository = createLoginRepository(db)
    await repository.addNeverSaved('https://a.example', 1)
    await repository.addNeverSaved('https://a.example', 5)
    expect(await repository.neverSaved()).toEqual([{ origin: 'https://a.example', addedAt: 5 }])
    expect(await repository.isNeverSaved('https://a.example')).toBe(true)
    expect(await repository.isNeverSaved('http://a.example')).toBe(false)
    expect(await repository.removeNeverSaved('https://a.example')).toBe(true)
    expect(await repository.removeNeverSaved('https://a.example')).toBe(false)

    const insert = db.prepare('INSERT INTO logins_never_saved (origin, added_at) VALUES (?, ?)')
    for (let i = 0; i < MAX_NEVER_SAVED_SITES; i += 1) {
      insert.run(`https://s${String(i)}.example`, 10 + i)
    }
    await repository.addNeverSaved('https://new.example', 1_000_000)
    const all = await repository.neverSaved()
    expect(all).toHaveLength(MAX_NEVER_SAVED_SITES)
    expect(await repository.isNeverSaved('https://s0.example')).toBe(false)
    expect(await repository.isNeverSaved('https://new.example')).toBe(true)
  })

  it('leaves no copy of a deleted or replaced login in the database file or its log', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dainamo-logins-'))
    try {
      const path = join(dir, 'profile.sqlite')
      const db = await openDatabase({ path, migrations: MIGRATIONS, log: testLogger() }, (d) => d)
      const secureDelete = () => db.prepare('PRAGMA secure_delete').get()
      const before = secureDelete()
      const repository = createLoginRepository(db)
      const blob = (name: string) => bytes(`${name}-${'x'.repeat(64)}`)
      const [deleted = -1, replaced = -1] = await repository.insert([
        {
          origin: 'https://deleted.example',
          usernameEncrypted: blob('DELETED-USER'),
          passwordEncrypted: blob('DELETED-PASSWORD'),
          createdAt: 1,
          updatedAt: 1,
        },
        {
          origin: 'https://kept.example',
          usernameEncrypted: blob('KEPT-USER'),
          passwordEncrypted: blob('OLD-PASSWORD'),
          createdAt: 1,
          updatedAt: 1,
        },
      ])
      const onDisk = () =>
        [path, `${path}-wal`]
          .map((file) => (existsSync(file) ? readFileSync(file).toString('latin1') : ''))
          .join('')
      // The test can see them: written to the log, then to the database file.
      expect(onDisk()).toContain('DELETED-PASSWORD')
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      expect(onDisk()).toContain('OLD-PASSWORD')

      expect(await repository.remove(deleted)).toBe(true)
      expect(
        await repository.update(replaced, { passwordEncrypted: blob('NEW-PASSWORD'), at: 2 }),
      ).toBe(true)
      const after = onDisk()
      for (const gone of ['DELETED-USER', 'DELETED-PASSWORD', 'deleted.example', 'OLD-PASSWORD']) {
        expect(after).not.toContain(gone)
      }
      expect(after).toContain('NEW-PASSWORD')
      // The rest of the profile keeps SQLite's setting.
      expect(secureDelete()).toEqual(before)
      db.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
