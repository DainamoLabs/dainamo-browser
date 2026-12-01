import { describe, expect, it } from 'vitest'
import { forbiddenSandboxSwitches, SANDBOX_DISABLING_SWITCHES } from './sandbox-switches'

const switches =
  (...present: string[]) =>
  (name: string) =>
    present.includes(name)

describe('forbiddenSandboxSwitches', () => {
  it('refuses --no-sandbox in a packaged build', () => {
    expect(forbiddenSandboxSwitches(true, switches('no-sandbox'))).toEqual(['no-sandbox'])
  })

  it('refuses every switch that turns part of the sandbox off', () => {
    expect(forbiddenSandboxSwitches(true, switches(...SANDBOX_DISABLING_SWITCHES))).toEqual([
      'no-sandbox',
      'no-zygote-sandbox',
      'disable-gpu-sandbox',
      'disable-seccomp-filter-sandbox',
    ])
  })

  it('accepts a normal command line, including unrelated switches', () => {
    expect(forbiddenSandboxSwitches(true, switches())).toEqual([])
    expect(forbiddenSandboxSwitches(true, switches('user-data-dir', 'lang'))).toEqual([])
  })

  it('does not check unpackaged (development) runs', () => {
    expect(forbiddenSandboxSwitches(false, switches('no-sandbox'))).toEqual([])
  })
})
