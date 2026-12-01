import type { EventPayload } from '@shared/ipc/contract'
import type { Surface } from '@shared/ipc/surface'
import type { BrowserImport } from '../../import/browser-import'
import type { EventTarget, IpcRouter } from '../router'
import { withDialog } from './dialogs'

export interface ImportHandlerDeps {
  readonly importer: Pick<BrowserImport, 'listBrowsers' | 'start' | 'state' | 'cancel'>
  /** The webContents with id `contentsId`, to send it progress; undefined once it is gone. */
  readonly contentsOf: (contentsId: number) => EventTarget | undefined
}

/**
 * Settings → Import (D-069 to D-074). The contract allows these channels on
 * dainamo://settings only; pages name a browser and one of its listed profiles, never a
 * path. Progress and the result go to the page that started the import and to every
 * settings page that asked for its state meanwhile (one reloaded or opened during it).
 */
export function registerImportHandlers(router: IpcRouter, deps: ImportHandlerDeps): void {
  const { importer } = deps
  /** Pages following the running import, by webContents id. */
  const followers = new Map<number, Surface>()

  const send = <C extends 'import:progress' | 'import:finished'>(
    channel: C,
    payload: EventPayload<C>,
  ) => {
    for (const [contentsId, surface] of followers) {
      const target = deps.contentsOf(contentsId)
      if (target === undefined) followers.delete(contentsId)
      else router.emit(target, surface, channel, payload)
    }
  }

  router.handle('import:list-browsers', () => importer.listBrowsers())

  router.handle('import:start', async (request, { senderId, surface }) => {
    // Whether this call ran an import (not refused by the dialog guard, not "busy").
    const call = { ran: false }
    try {
      const result = await withDialog(() => {
        call.ran = true
        followers.set(senderId, surface)
        return importer.start(request, senderId, (progress) => {
          send('import:progress', progress)
        })
      })
      if (result.outcome === 'busy') call.ran = false
      // Followers that reloaded lost the start call's answer: they get it as an event.
      if (result.outcome === 'finished') send('import:finished', { source: request.source, result })
      return result
    } finally {
      // The import this call ran is over; another one still running keeps its followers.
      if (call.ran) followers.clear()
    }
  })

  router.handle('import:state', (_request, { senderId, surface }) => {
    const state = importer.state()
    if (state.running) followers.set(senderId, surface)
    return state
  })

  router.handle('import:cancel', () => {
    importer.cancel()
  })
}
