import { describe, expect, it } from 'vitest'
import {
  exportConfirmed,
  exportNeedsTyping,
  filterLogins,
  importSummary,
  reauthNote,
} from './passwords-text'

const login = (id: number, origin: string, username: string) => ({
  id,
  origin,
  username,
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  timesUsed: 0,
})

describe('dainamo://passwords text', () => {
  it('searches sites and user names, sorted by site', () => {
    const logins = [
      login(1, 'https://b.example', 'Zed'),
      login(2, 'https://a.example', 'bob'),
      login(3, 'https://a.example', 'alice'),
    ]
    expect(filterLogins(logins, '').map(({ id }) => id)).toEqual([3, 2, 1])
    expect(filterLogins(logins, ' ZED ').map(({ id }) => id)).toEqual([1])
    expect(filterLogins(logins, 'a.EXAMPLE').map(({ id }) => id)).toEqual([3, 2])
  })

  it('says what an import did', () => {
    const base = { reason: null, imported: 0, duplicates: 0, conflicts: 0, invalid: 0, skipped: 0 }
    expect(importSummary({ ...base, outcome: 'cancelled' })).toBeNull()
    expect(importSummary({ ...base, outcome: 'imported', imported: 1, invalid: 2 })).toBe(
      'Imported 1 password. 2 rows skipped as invalid.',
    )
    expect(importSummary({ ...base, outcome: 'failed', reason: 'too-large' })).toContain('4 MB')
  })

  it('is honest about re-authentication', () => {
    expect(reauthNote('none')).toContain('no way to ask')
    expect(reauthNote('touch-id')).toContain('Touch ID')
  })

  it('asks for a typed "export" where nothing else verifies the user', () => {
    expect(exportNeedsTyping('none')).toBe(true)
    expect(exportNeedsTyping(undefined)).toBe(true)
    expect(exportNeedsTyping('touch-id')).toBe(false)
    expect(exportNeedsTyping('test')).toBe(false)
    expect(exportConfirmed(' Export ')).toBe(true)
    expect(exportConfirmed('')).toBe(false)
    expect(exportConfirmed('exp')).toBe(false)
    expect(exportConfirmed('export now')).toBe(false)
  })
})
