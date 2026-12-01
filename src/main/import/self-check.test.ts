import { describe, expect, it } from 'vitest'
import { IMPORT_CHECK_ENV, IMPORT_CHECK_SWITCH, importCheckRequested } from './self-check'

describe('the packaged import process check (D-071)', () => {
  const switches =
    (...names: string[]) =>
    (name: string) =>
      names.includes(name)

  it('runs only with both the switch and the environment variable', () => {
    expect(importCheckRequested(switches(IMPORT_CHECK_SWITCH), { [IMPORT_CHECK_ENV]: '1' })).toBe(
      true,
    )
    // Arguments alone (a link or shortcut) cannot start it.
    expect(importCheckRequested(switches(IMPORT_CHECK_SWITCH), {})).toBe(false)
    expect(
      importCheckRequested(switches(IMPORT_CHECK_SWITCH), { [IMPORT_CHECK_ENV]: 'true' }),
    ).toBe(false)
    expect(importCheckRequested(switches(), { [IMPORT_CHECK_ENV]: '1' })).toBe(false)
  })
})
