// Electron fuses for packaged builds (docs/security.md, "Packaged builds"). Flipped by the
// afterPack hook in electron-builder.config.ts and checked on the built binary by
// scripts/verify-package.ts. Fuses are bits in the Electron binary itself, so they cannot
// be changed by the app, its environment or its command line.
import { FuseState, FuseV1Options, FuseVersion, type FuseV1Config } from '@electron/fuses'

/** Electron's platform names, as electron-builder reports them (`electronPlatformName`). */
export type PackagedPlatform = 'darwin' | 'mas' | 'win32' | 'linux'

export function isPackagedPlatform(value: string): value is PackagedPlatform {
  return value === 'darwin' || value === 'mas' || value === 'win32' || value === 'linux'
}

/** The state every fuse must have on `platform`. */
export function fusesFor(platform: PackagedPlatform): Record<FuseV1Options, boolean> {
  return {
    // The app binary can never act as a plain Node.js (ELECTRON_RUN_AS_NODE).
    [FuseV1Options.RunAsNode]: false,
    // Cookies on disk are encrypted with the OS keychain key, as in Chrome.
    [FuseV1Options.EnableCookieEncryption]: true,
    // NODE_OPTIONS and --inspect* cannot inject code or open a debugger into main.
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    // app.asar is checked against the hash in Info.plist / the exe's resources. Electron
    // supports this on macOS and Windows only.
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: platform !== 'linux',
    // Code loads only from app.asar, never from a loose `app/` folder next to it.
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    // There is no separate browser-process V8 snapshot to load.
    [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
    // file:// gets no privileges beyond those of a normal web origin.
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    // Electron's default: WebAssembly bounds checks use signal-based trap handlers.
    [FuseV1Options.WasmTrapHandlers]: true,
  }
}

/**
 * The config for `flipFuses`. `strictlyRequireAllFuses` makes flipping fail when an Electron
 * upgrade adds a fuse this table does not set, so every new fuse gets a decision.
 */
export function fuseConfigFor(platform: PackagedPlatform): FuseV1Config {
  return {
    version: FuseVersion.V1,
    strictlyRequireAllFuses: true,
    // Flipping a fuse edits the binary and breaks its signature. Apple silicon refuses to
    // run unsigned code, so the bundle is ad-hoc re-signed; a real identity (when signing
    // is enabled) signs over it afterwards.
    resetAdHocDarwinSignature: platform === 'darwin' || platform === 'mas',
    ...fusesFor(platform),
  }
}

/** Every fuse this version of @electron/fuses knows. */
export const FUSE_OPTIONS: readonly FuseV1Options[] = Object.values(FuseV1Options).filter(
  (value): value is FuseV1Options => typeof value === 'number',
)

const STATE_NAMES: Readonly<Record<number, string>> = {
  [FuseState.ENABLE]: 'enabled',
  [FuseState.DISABLE]: 'disabled',
  [FuseState.REMOVED]: 'removed',
  [FuseState.INHERIT]: 'inherited',
}

/** How the fuses read from a binary (`getCurrentFuseWire`) differ from `fusesFor(platform)`. */
export function fuseMismatches(
  wire: Partial<Record<FuseV1Options, FuseState>>,
  platform: PackagedPlatform,
): string[] {
  const failures: string[] = []
  const expected = fusesFor(platform)
  for (const option of FUSE_OPTIONS) {
    const actual = wire[option]
    const enabled = expected[option]
    const wanted = enabled ? FuseState.ENABLE : FuseState.DISABLE
    if (actual !== wanted) {
      const state = actual === undefined ? 'missing' : (STATE_NAMES[actual] ?? String(actual))
      failures.push(
        `fuse ${FuseV1Options[option]} is ${state}, expected ${STATE_NAMES[wanted] ?? ''}`,
      )
    }
  }
  return failures
}
