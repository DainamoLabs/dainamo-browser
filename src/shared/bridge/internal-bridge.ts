import type { AppInfo } from '../ipc/contract'

/**
 * The API exposed as `window.dainamo` on dainamo:// pages only. Which methods actually work
 * depends on the page: the main process checks the calling page's host for every channel.
 */
export interface InternalBridge {
  readonly app: {
    getInfo(): Promise<AppInfo>
  }
}
