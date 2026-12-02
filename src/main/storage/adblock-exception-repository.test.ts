import { MAX_ADBLOCK_EXCEPTIONS } from '@shared/adblock'
import { describe, expect, it } from 'vitest'
import { createAdblockExceptionRepository } from './adblock-exception-repository'
import { openTestDatabase } from './testing'

describe('adblock exception repository (migration 011, D-097)', () => {
  it('adds, updates, lists by site and removes', async () => {
    const repository = createAdblockExceptionRepository(openTestDatabase())
    expect(await repository.all()).toEqual([])
    expect(await repository.add('b.example', 2)).toEqual([])
    expect(await repository.add('a.example', 1)).toEqual([])
    expect(await repository.add('b.example', 3)).toEqual([])
    expect(await repository.all()).toEqual([
      { site: 'a.example', addedAt: 1 },
      { site: 'b.example', addedAt: 3 },
    ])
    expect(await repository.remove('a.example')).toBe(true)
    expect(await repository.remove('a.example')).toBe(false)
    expect(await repository.all()).toEqual([{ site: 'b.example', addedAt: 3 }])
  })

  it('prunes the oldest sites past the bound', async () => {
    const db = openTestDatabase()
    const repository = createAdblockExceptionRepository(db)
    const insert = db.prepare('INSERT INTO adblock_exceptions (site, added_at) VALUES (?, ?)')
    for (let i = 0; i < MAX_ADBLOCK_EXCEPTIONS; i += 1) insert.run(`s${String(i)}.example`, 10 + i)
    expect(await repository.add('new.example', 1_000_000)).toEqual(['s0.example'])
    const all = await repository.all()
    expect(all).toHaveLength(MAX_ADBLOCK_EXCEPTIONS)
    expect(all.some((entry) => entry.site === 'new.example')).toBe(true)
  })
})
