import { describe, expect, it, vi } from 'vitest'
import { createLoginRepository } from '../storage/login-repository'
import { openTestDatabase, testLogger } from '../storage/testing'
import { CipherUnavailableError, createTestCipher, type LoginCipher } from './login-cipher'
import { createLoginStore } from './login-store'

async function setup(cipher: LoginCipher = createTestCipher()) {
  const db = openTestDatabase()
  const repository = createLoginRepository(db)
  const log = testLogger()
  let clock = 100
  const store = await createLoginStore({ repository, cipher, log, now: () => (clock += 1) })
  return { db, repository, store, log }
}

describe('login store (D-104)', () => {
  it('saves encrypted, classifies new, same and update, and knows origins from memory', async () => {
    const { db, store } = await setup()
    const changed = vi.fn()
    store.onChange(changed)
    expect(store.hasLogins('https://a.example')).toBe(false)
    expect(await store.save('https://a.example', 'alice', 'pw1')).toEqual({ kind: 'new' })
    expect(store.hasLogins('https://a.example')).toBe(true)
    expect(store.hasLogins('http://a.example')).toBe(false)
    expect(store.hasLogins('https://sub.a.example')).toBe(false)

    // Nothing readable in the database.
    const raw = db.prepare('SELECT * FROM logins').all()
    expect(JSON.stringify(raw)).not.toContain('alice')
    expect(JSON.stringify(raw)).not.toContain('pw1')

    const [account] = await store.accountsFor('https://a.example')
    const id = account?.id ?? -1
    expect(await store.classify('https://a.example', 'alice', 'pw1')).toEqual({ kind: 'same', id })
    expect(await store.classify('https://a.example', 'alice', 'pw2')).toEqual({
      kind: 'update',
      id,
    })
    expect(await store.classify('https://a.example', 'bob', 'pw1')).toEqual({ kind: 'new' })
    expect(await store.save('https://a.example', 'alice', 'pw2')).toEqual({ kind: 'update', id })
    expect(await store.secret(id)).toEqual({
      id,
      origin: 'https://a.example',
      username: 'alice',
      password: 'pw2',
    })
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('refuses what is not a login', async () => {
    const { store } = await setup()
    await expect(store.save('https://a.example/', 'a', 'p')).rejects.toThrow()
    await expect(store.save('javascript:x', 'a', 'p')).rejects.toThrow()
    await expect(store.save('https://a.example', 'a', '')).rejects.toThrow()
    await expect(store.save('https://a.example', 'a'.repeat(1025), 'p')).rejects.toThrow()
    await expect(store.save('https://a.example', 'a', 'p'.repeat(4097))).rejects.toThrow()
    await expect(store.addNeverSaved('https://a.example/path')).rejects.toThrow()
  })

  it('edits, refusing a user name another login of the site has', async () => {
    const { store } = await setup()
    await store.save('https://a.example', 'alice', 'pw1')
    await store.save('https://a.example', 'bob', 'pw2')
    const accounts = await store.accountsFor('https://a.example')
    const alice = accounts.find((account) => account.username === 'alice')?.id ?? -1
    expect(await store.edit(alice, { username: 'bob' })).toBe('conflict')
    expect(await store.edit(alice, { username: 'carol', password: 'new' })).toBe('edited')
    expect(await store.secret(alice)).toMatchObject({ username: 'carol', password: 'new' })
    expect(await store.edit(9999, { password: 'x' })).toBe('missing')
    expect(await store.remove(alice)).toBe(true)
    expect(store.hasLogins('https://a.example')).toBe(true)
    const bob = accounts.find((account) => account.username === 'bob')?.id ?? -1
    expect(await store.remove(bob)).toBe(true)
    expect(store.hasLogins('https://a.example')).toBe(false)
  })

  it('imports, counting duplicates and conflicts (keeping what is saved)', async () => {
    const { store } = await setup()
    await store.save('https://a.example', 'alice', 'pw1')
    expect(
      await store.importLogins([
        { origin: 'https://a.example', username: 'alice', password: 'pw1' },
        { origin: 'https://a.example', username: 'alice', password: 'other' },
        { origin: 'https://b.example', username: 'bob', password: 'pw2' },
        { origin: 'https://b.example', username: 'bob', password: 'pw2' },
      ]),
    ).toEqual({ imported: 1, duplicates: 2, conflicts: 1, skipped: 0 })
    expect(
      await store.secret((await store.accountsFor('https://a.example'))[0]?.id ?? -1),
    ).toMatchObject({ password: 'pw1' })
    expect(store.hasLogins('https://b.example')).toBe(true)
    expect((await store.exportAll()).map(({ username }) => username).sort()).toEqual([
      'alice',
      'bob',
    ])
  })

  it('remembers sites never to save', async () => {
    const { store } = await setup()
    await store.addNeverSaved('https://a.example')
    expect(await store.isNeverSaved('https://a.example')).toBe(true)
    expect(await store.isNeverSaved('https://b.example')).toBe(false)
    expect(await store.removeNeverSaved('https://a.example')).toBe(true)
    expect(await store.neverSaved()).toEqual([])
  })

  it('stores nothing when the cipher refuses (Linux without a keyring)', async () => {
    const refusing: LoginCipher = {
      kind: 'os',
      availability: () => Promise.resolve({ available: false, reason: 'no-keyring' }),
      encrypt: () => Promise.reject(new CipherUnavailableError('no-keyring')),
      decrypt: () => Promise.reject(new CipherUnavailableError('no-keyring')),
    }
    const { store, db } = await setup(refusing)
    await expect(store.save('https://a.example', 'a', 'p')).rejects.toBeInstanceOf(
      CipherUnavailableError,
    )
    expect(db.prepare('SELECT COUNT(*) AS n FROM logins').get()).toEqual({ n: 0 })
    expect(store.hasLogins('https://a.example')).toBe(false)
  })

  it('never logs a user name or password', async () => {
    const { store, log } = await setup()
    await store.save('https://a.example', 'alice-secret-name', 'hunter2-secret')
    await store.importLogins([{ origin: 'https://b.example', username: 'x', password: 'y-pw' }])
    const logged = JSON.stringify([
      log.debug.mock.calls,
      log.info.mock.calls,
      log.warn.mock.calls,
      log.error.mock.calls,
    ])
    expect(logged).not.toContain('alice-secret-name')
    expect(logged).not.toContain('hunter2-secret')
    expect(logged).not.toContain('y-pw')
  })
})
