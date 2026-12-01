import { parseInternalUrl } from '@shared/internal-url'
import type { Surface } from '@shared/ipc/surface'
import { originOf } from '@shared/url-origin'
import type { ContentsRole } from '../app/contents-registry'

/** The parts of an IPC event the resolver needs; structurally satisfied by Electron's events. */
export interface IpcSenderInfo {
  readonly sender: { readonly id: number; readonly mainFrame: unknown }
  readonly senderFrame: { readonly url: string; readonly parent: unknown } | null
}

export interface SurfaceResolverOptions {
  readonly roleOf: (webContentsId: number) => ContentsRole | undefined
  /** Origin the browser UI is served from: the Vite dev server in development, else dainamo://ui. */
  readonly browserUiOrigin: string
}

/**
 * Determines the calling surface from main-process-side facts only: which webContents sent
 * the message (registered role) and the URL of the frame that sent it. Subframes and
 * unregistered senders are never trusted.
 */
export function createSurfaceResolver(options: SurfaceResolverOptions) {
  return (event: IpcSenderInfo): Surface | null => {
    const frame = event.senderFrame
    // Only the top-level frame of the sending webContents is trusted.
    if (frame === null || frame !== event.sender.mainFrame) return null

    switch (options.roleOf(event.sender.id)) {
      case 'browser-ui':
        return originOf(frame.url) === options.browserUiOrigin ? { kind: 'chrome' } : null
      // The suggestion overlay is served by the browser UI's origin too; its role (only
      // main registers it) is what tells it apart.
      case 'suggestions':
        return originOf(frame.url) === options.browserUiOrigin ? { kind: 'suggestions' } : null
      case 'tab': {
        const host = parseInternalUrl(frame.url)
        return host === null ? null : { kind: 'internal', host }
      }
      // The import sandbox has no preload API: it talks to main over its own port only.
      case 'import-sandbox':
      case undefined:
        return null
    }
  }
}
