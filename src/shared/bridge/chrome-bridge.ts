/**
 * The API the browser UI preload exposes as `window.dainamo`.
 * M0 only exposes static app information; IPC-backed namespaces arrive with the IPC contract
 * in M1 (docs/phase-1-plan.md).
 */
export type Platform = 'darwin' | 'win32' | 'linux'

export interface ChromeBridge {
  readonly platform: Platform
  readonly versions: Readonly<{ electron: string; chrome: string }>
}
