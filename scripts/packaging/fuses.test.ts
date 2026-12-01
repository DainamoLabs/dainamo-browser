import { FuseState, FuseV1Options } from '@electron/fuses'
import { describe, expect, it } from 'vitest'
import { FUSE_OPTIONS, fuseConfigFor, fuseMismatches, fusesFor } from './fuses'

// The values docs/security.md requires. A change here is a security decision: record it in
// docs/decisions.md and docs/security.md first.
describe('packaged fuses', () => {
  it.each(['darwin', 'win32', 'linux'] as const)('locks down the binary on %s', (platform) => {
    const fuses = fusesFor(platform)
    expect(fuses[FuseV1Options.RunAsNode]).toBe(false)
    expect(fuses[FuseV1Options.EnableNodeOptionsEnvironmentVariable]).toBe(false)
    expect(fuses[FuseV1Options.EnableNodeCliInspectArguments]).toBe(false)
    expect(fuses[FuseV1Options.EnableCookieEncryption]).toBe(true)
    expect(fuses[FuseV1Options.OnlyLoadAppFromAsar]).toBe(true)
    expect(fuses[FuseV1Options.GrantFileProtocolExtraPrivileges]).toBe(false)
  })

  it('validates asar integrity where Electron supports it (macOS, Windows)', () => {
    expect(fusesFor('darwin')[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(true)
    expect(fusesFor('win32')[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(true)
    expect(fusesFor('linux')[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(false)
  })

  it('sets every fuse Electron defines, and fails on fuses it does not know', () => {
    const config = fuseConfigFor('linux')
    expect(FUSE_OPTIONS).toHaveLength(9)
    for (const option of FUSE_OPTIONS) expect(typeof config[option]).toBe('boolean')
    expect(config.strictlyRequireAllFuses).toBe(true)
  })

  it('re-signs ad hoc on macOS only', () => {
    expect(fuseConfigFor('darwin').resetAdHocDarwinSignature).toBe(true)
    expect(fuseConfigFor('win32').resetAdHocDarwinSignature).toBe(false)
    expect(fuseConfigFor('linux').resetAdHocDarwinSignature).toBe(false)
  })
})

describe('fuseMismatches', () => {
  /** The wire as getCurrentFuseWire reports it, without the fuses in `missing`. */
  const asRead = (platform: 'darwin' | 'linux', missing: FuseV1Options[] = []) => {
    const wire: Partial<Record<FuseV1Options, FuseState>> = {}
    const fuses = fusesFor(platform)
    for (const option of FUSE_OPTIONS) {
      if (!missing.includes(option))
        wire[option] = fuses[option] ? FuseState.ENABLE : FuseState.DISABLE
    }
    return wire
  }

  it('accepts a binary flipped as required', () => {
    expect(fuseMismatches(asRead('darwin'), 'darwin')).toEqual([])
  })

  it('names each fuse in the wrong state', () => {
    const wire = {
      ...asRead('linux', [FuseV1Options.WasmTrapHandlers]),
      [FuseV1Options.RunAsNode]: FuseState.ENABLE,
    }
    expect(fuseMismatches(wire, 'linux')).toEqual([
      'fuse RunAsNode is enabled, expected disabled',
      'fuse WasmTrapHandlers is missing, expected enabled',
    ])
  })
})
