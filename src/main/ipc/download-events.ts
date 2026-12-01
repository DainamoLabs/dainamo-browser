import type { Surface } from '@shared/ipc/surface'
import type { DownloadManager } from '../downloads/download-manager'
import type { Logger } from '../logging'
import type { IpcRouter } from './router'
import type { BroadcastTarget } from './settings-events'
import type { IpcSenderInfo } from './surface-resolver'

export interface DownloadEventsOptions {
  readonly downloads: Pick<DownloadManager, 'onEvent' | 'summary'>
  readonly router: IpcRouter
  /** Every live webContents (Electron's `webContents.getAllWebContents()`). */
  readonly allContents: () => readonly BroadcastTarget[]
  readonly resolveSurface: (event: IpcSenderInfo) => Surface | null
  /**
   * Whether `contentsId` shows these downloads: private windows see only their private
   * session's, regular windows only the profile's (D-051). All by default.
   */
  readonly includes?: (contentsId: number) => boolean
  readonly log: Logger
}

/**
 * Pushes download changes: each change to open dainamo://downloads pages, and the overall
 * progress to browser UIs (the toolbar button). Targets are resolved like IPC senders, from
 * their registered role and committed main-frame URL, so web pages never receive them.
 * Returns the dispose function.
 */
export function installDownloadEvents(options: DownloadEventsOptions): () => void {
  return options.downloads.onEvent((event) => {
    const summary = options.downloads.summary()
    for (const contents of options.allContents()) {
      try {
        if (contents.isDestroyed()) continue
        if (options.includes !== undefined && !options.includes(contents.id)) continue
        const frame = contents.mainFrame
        const surface = options.resolveSurface({
          sender: { id: contents.id, mainFrame: frame },
          senderFrame: frame,
        })
        if (surface === null) continue
        if (surface.kind === 'internal' && surface.host === 'downloads') {
          options.router.emit(contents, surface, 'downloads:changed', event)
        } else if (surface.kind === 'chrome') {
          options.router.emit(contents, surface, 'downloads:summary-changed', summary)
        }
      } catch (error) {
        // A renderer that is going away (crashed, closing) must not stop the others.
        options.log.warn('could not send a download change', { contentsId: contents.id, error })
      }
    }
  })
}
