import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { developmentUserDataDir } from './profile-location'

const base = {
  isPackaged: false,
  hasUserDataDirSwitch: false,
  appDataDir: join('/Users', 'someone', 'Library', 'Application Support'),
  appName: 'Dainamo Browser',
}

describe('developmentUserDataDir', () => {
  it('gives unpackaged runs their own profile next to the default one', () => {
    expect(developmentUserDataDir(base)).toBe(join(base.appDataDir, 'Dainamo Browser Dev'))
  })

  it('keeps the default profile for packaged builds', () => {
    expect(developmentUserDataDir({ ...base, isPackaged: true })).toBeUndefined()
  })

  it('never overrides an explicit --user-data-dir', () => {
    expect(developmentUserDataDir({ ...base, hasUserDataDirSwitch: true })).toBeUndefined()
    expect(
      developmentUserDataDir({ ...base, isPackaged: true, hasUserDataDirSwitch: true }),
    ).toBeUndefined()
  })
})
