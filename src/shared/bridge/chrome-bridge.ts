import type { AppInfo, WindowState } from '../ipc/contract'
import type { Platform } from '../platform'

/** The API the browser UI preload exposes as `window.dainamo`. */
export interface ChromeBridge {
  readonly platform: Platform
  readonly versions: Readonly<{ electron: string; chrome: string }>
  readonly app: {
    getInfo(): Promise<AppInfo>
  }
  readonly window: {
    getState(): Promise<WindowState>
    /** Returns an unsubscribe function. */
    onStateChanged(listener: (state: WindowState) => void): () => void
  }
}
