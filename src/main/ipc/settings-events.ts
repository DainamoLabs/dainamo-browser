import type { SearchEngine } from '@shared/search-engines'
import { resolveSearchEngine } from '@shared/settings/schema'
import type { Surface } from '@shared/ipc/surface'
import type { Logger } from '../logging'
import type { SettingsService } from '../services/settings'
import { aiSidebarStateOf } from './handlers/sidebar'
import type { EventTarget, IpcRouter } from './router'
import type { IpcSenderInfo } from './surface-resolver'

/** A webContents as far as the broadcast needs it (structurally an Electron WebContents). */
export interface BroadcastTarget extends EventTarget {
  readonly mainFrame: { readonly url: string; readonly parent: unknown }
}

export interface SettingsEventsOptions {
  readonly settings: Pick<SettingsService, 'onChange'>
  readonly router: IpcRouter
  /** Every live webContents (Electron's `webContents.getAllWebContents()`). */
  readonly allContents: () => readonly BroadcastTarget[]
  /** The IPC surface resolver: who a webContents is, judged as if it had sent a message. */
  readonly resolveSurface: (event: IpcSenderInfo) => Surface | null
  readonly log: Logger
}

/**
 * Keeps renderers in step with settings changed anywhere (docs/architecture.md, "Settings"):
 * open dainamo://settings pages get every new snapshot, and browser UIs get the search
 * engine (so the address bar's hint switches at once) and the AI sidebar's state. Each
 * target's surface is resolved the same way as for incoming IPC, from its registered role
 * and its main frame's committed URL. Returns the dispose function.
 */
export function installSettingsEvents(options: SettingsEventsOptions): () => void {
  const surfaceOf = (contents: BroadcastTarget): Surface | null => {
    if (contents.isDestroyed()) return null
    const frame = contents.mainFrame
    return options.resolveSurface({
      sender: { id: contents.id, mainFrame: frame },
      senderFrame: frame,
    })
  }

  return options.settings.onChange((key, settings) => {
    const engine: SearchEngine | null =
      key === 'search.engine' ? resolveSearchEngine(settings['search.engine']) : null
    const sidebar =
      key === 'aiSidebar.open' || key === 'aiSidebar.width' ? aiSidebarStateOf(settings) : null
    for (const contents of options.allContents()) {
      try {
        const surface = surfaceOf(contents)
        if (surface === null) continue
        if (surface.kind === 'internal' && surface.host === 'settings') {
          options.router.emit(contents, surface, 'settings:changed', settings)
        } else if (surface.kind === 'chrome') {
          if (engine !== null) {
            options.router.emit(contents, surface, 'search:engine-changed', { ...engine })
          }
          if (sidebar !== null)
            options.router.emit(contents, surface, 'sidebar:state-changed', sidebar)
        }
      } catch (error) {
        // A renderer that is going away (crashed, closing) must not stop the others.
        options.log.warn('could not send a settings change', { contentsId: contents.id, error })
      }
    }
  })
}
