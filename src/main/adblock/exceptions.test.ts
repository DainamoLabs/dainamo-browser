import { MAX_ADBLOCK_EXCEPTIONS } from '@shared/adblock'
import { describe, expect, it, vi } from 'vitest'
import { createAdblockExceptionRepository } from '../storage/adblock-exception-repository'
import { openTestDatabase, testLogger } from '../storage/testing'
import {
  createAdblockExceptions,
  createPrivateAdblockExceptions,
  exceptionsFor,
  NO_PRIVATE_EXCEPTIONS,
} from './exceptions'

async function profile(now = () => 1000) {
  const db = openTestDatabase()
  const repository = createAdblockExceptionRepository(db)
  const exceptions = await createAdblockExceptions(repository, testLogger(), now)
  return { db, repository, exceptions }
}

describe('ad blocking exceptions (D-097)', () => {
  it('allows and blocks sites again, at once and stored', async () => {
    const { repository, exceptions } = await profile()
    const changed = vi.fn()
    exceptions.onChange(changed)
    await exceptions.setAllowed('news.example', true)
    expect(exceptions.isAllowed('news.example')).toBe(true)
    expect(exceptions.isAllowed('other.example')).toBe(false)
    expect(exceptions.list()).toEqual([{ site: 'news.example', addedAt: 1000 }])
    expect(await repository.all()).toEqual([{ site: 'news.example', addedAt: 1000 }])
    expect(changed).toHaveBeenCalledWith('news.example', true)

    await exceptions.setAllowed('news.example', false)
    expect(exceptions.isAllowed('news.example')).toBe(false)
    expect(await repository.all()).toEqual([])
    expect(changed).toHaveBeenLastCalledWith('news.example', false)
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('loads the stored sites on start, and ignores anything that is not a site', async () => {
    const db = openTestDatabase()
    const repository = createAdblockExceptionRepository(db)
    await repository.add('kept.example', 1)
    await repository.add('https://not-a-site.example/', 2)
    const exceptions = await createAdblockExceptions(repository, testLogger())
    expect(exceptions.list().map((entry) => entry.site)).toEqual(['kept.example'])
  })

  it('refuses names that are not sites', async () => {
    const { exceptions } = await profile()
    for (const site of ['', 'Upper.example', 'a.example/path', 'a.example:80']) {
      await exceptions.setAllowed(site, true)
    }
    expect(exceptions.list()).toEqual([])
  })

  it('keeps the newest sites within the bound', async () => {
    const { db, exceptions } = await profile()
    const insert = db.prepare('INSERT INTO adblock_exceptions (site, added_at) VALUES (?, ?)')
    for (let i = 0; i < MAX_ADBLOCK_EXCEPTIONS; i += 1) insert.run(`s${String(i)}.example`, i)
    const reloaded = await createAdblockExceptions(
      createAdblockExceptionRepository(db),
      testLogger(),
      () => 10_000_000,
    )
    expect(exceptions.list()).toHaveLength(0)
    await reloaded.setAllowed('new.example', true)
    expect(reloaded.isAllowed('new.example')).toBe(true)
    expect(reloaded.isAllowed('s0.example')).toBe(false)
    expect(reloaded.list()).toHaveLength(MAX_ADBLOCK_EXCEPTIONS)
  })

  it('applies a change for this run even if storing it fails', async () => {
    const log = testLogger()
    const exceptions = await createAdblockExceptions(
      {
        all: () => Promise.resolve([]),
        add: () => Promise.reject(new Error('disk full')),
        remove: () => Promise.resolve(true),
      },
      log,
    )
    await expect(exceptions.setAllowed('a.example', true)).rejects.toThrow('disk full')
    expect(exceptions.isAllowed('a.example')).toBe(true)
    expect(log.error).toHaveBeenCalled()
  })
})

describe('private window exceptions (D-097)', () => {
  it('reads the profile, keeps its own changes in memory only, and forgets them', async () => {
    const { repository, exceptions } = await profile()
    await exceptions.setAllowed('shared.example', true)
    const session = createPrivateAdblockExceptions(exceptions)
    const changed = vi.fn()
    session.onChange(changed)
    expect(session.isAllowed('shared.example')).toBe(true)

    await session.setAllowed('private.example', true)
    await session.setAllowed('shared.example', false)
    expect(session.isAllowed('private.example')).toBe(true)
    expect(session.isAllowed('shared.example')).toBe(false)
    expect(exceptions.isAllowed('private.example')).toBe(false)
    expect(exceptions.isAllowed('shared.example')).toBe(true)
    expect(await repository.all()).toEqual([{ site: 'shared.example', addedAt: 1000 }])
    expect(session.list()).toEqual([])

    // A profile change shows unless the private session decided that site.
    await exceptions.setAllowed('later.example', true)
    await exceptions.setAllowed('shared.example', false)
    expect(changed.mock.calls).toEqual([
      ['private.example', true],
      ['shared.example', false],
      ['later.example', true],
    ])

    session.dispose()
    await exceptions.setAllowed('after.example', true)
    expect(changed).toHaveBeenCalledTimes(3)
    expect(session.isAllowed('private.example')).toBe(false)
  })
})

describe('exceptionsFor (D-097)', () => {
  it('never falls back to the profile for a private tab', async () => {
    const { repository, exceptions } = await profile()
    await exceptions.setAllowed('news.example', true)
    expect(exceptionsFor(false, null, exceptions)).toBe(exceptions)
    const session = createPrivateAdblockExceptions(exceptions)
    expect(exceptionsFor(true, session, exceptions)).toBe(session)
    const none = exceptionsFor(true, null, exceptions)
    expect(none).toBe(NO_PRIVATE_EXCEPTIONS)
    expect(none.isAllowed('news.example')).toBe(false)
    await expect(none.setAllowed('other.example', true)).rejects.toThrow('no private')
    expect(none.list()).toEqual([])
    expect(await repository.all()).toEqual([{ site: 'news.example', addedAt: 1000 }])
  })
})
