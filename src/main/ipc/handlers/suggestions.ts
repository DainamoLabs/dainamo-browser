import { NavigationRefused } from '../../tabs/errors'
import { SuggestionRefused, type SuggestionSession } from '../../suggestions/suggestion-session'
import { IpcRejection, type IpcRouter } from '../router'

export interface SuggestionSessionLookup {
  /** The session of the window whose browser UI is webContents `id`. */
  readonly byBrowserUi: (id: number) => SuggestionSession | undefined
  /** The session whose overlay is webContents `id`. */
  readonly byOverlay: (id: number) => SuggestionSession | undefined
}

/** Refusals the user can cause (stale rows, a closed tab) become `invalid-request`. */
async function refusing<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof SuggestionRefused) throw new IpcRejection('invalid-request', error.message)
    if (error instanceof NavigationRefused) {
      throw new IpcRejection('invalid-request', 'this address cannot be opened')
    }
    throw error
  }
}

/**
 * Address-bar suggestions (docs/architecture.md, "Address-bar suggestions"): the browser UI
 * asks, opens, removes and shows; the overlay only reads its rows and reports clicks. Each
 * call acts on the sender's own window.
 */
export function registerSuggestionHandlers(
  router: IpcRouter,
  lookup: SuggestionSessionLookup,
): void {
  const fromUi = (senderId: number): SuggestionSession => {
    const session = lookup.byBrowserUi(senderId)
    if (session === undefined) throw new Error(`no suggestion session for webContents ${senderId}`)
    return session
  }
  const fromOverlay = (senderId: number): SuggestionSession => {
    const session = lookup.byOverlay(senderId)
    if (session === undefined) throw new IpcRejection('forbidden', 'not a suggestion overlay')
    return session
  }

  router.handle('suggestions:query', (request, { senderId }) =>
    refusing(() => fromUi(senderId).query(request)),
  )
  router.handle('suggestions:open', (request, { senderId }) =>
    refusing(() => fromUi(senderId).open(request)),
  )
  router.handle('suggestions:remove', (request, { senderId }) =>
    refusing(() => fromUi(senderId).remove(request)),
  )
  router.handle('suggestions:show-overlay', (request, { senderId }) => {
    fromUi(senderId).showOverlay(request)
  })
  router.handle('suggestions:hide-overlay', (_request, { senderId }) => {
    fromUi(senderId).hideOverlay()
  })
  router.handle('suggestions:overlay-get-state', (_request, { senderId }) =>
    fromOverlay(senderId).overlayState(),
  )
  router.handle('suggestions:overlay-pointer', (pointer, { senderId }) => {
    fromOverlay(senderId).overlayPointer(pointer)
  })
}
