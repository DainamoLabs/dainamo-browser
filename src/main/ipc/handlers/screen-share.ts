import { ShareRejection, type ScreenSharing } from '../../screen-share/screen-sharing'
import { IpcRejection, type IpcRouter } from '../router'

export interface ScreenShareHandlerDeps {
  readonly sharing: Pick<
    ScreenSharing<unknown>,
    'state' | 'choose' | 'cancel' | 'stop' | 'openSystemSettings'
  >
  /** Whether `uiId` is a browser window's UI (the contract already allows the browser UI only). */
  readonly isWindow: (uiId: number) => boolean
  /** Whether the window of browser UI `uiId` has the focus (the user is in it). */
  readonly isFocused: (uiId: number) => boolean
}

/**
 * The screen-sharing picker's intents (D18, D-157). The contract allows them to the browser UI
 * only; the sender's webContents id is its window's key, so a window only reads and answers
 * its own picker, and stops only its own tabs' shares. Sharing needs the window to have the
 * focus (the click is the user's) and one of the rows main offered for that request: any
 * other id is refused, so a compromised browser UI cannot name a source of its own.
 */
export function registerScreenShareHandlers(router: IpcRouter, deps: ScreenShareHandlerDeps): void {
  const windowOf = (senderId: number): number => {
    if (!deps.isWindow(senderId)) throw new IpcRejection('forbidden', 'not a browser window')
    return senderId
  }

  const focusedWindowOf = (senderId: number): number => {
    const uiId = windowOf(senderId)
    if (!deps.isFocused(uiId)) throw new IpcRejection('forbidden', 'the window is not focused')
    return uiId
  }

  router.handle('screen-share:get-state', (_request, { senderId }) =>
    deps.sharing.state(windowOf(senderId)),
  )

  router.handle('screen-share:choose', ({ requestId, sourceId, audio }, { senderId }) => {
    const uiId = focusedWindowOf(senderId)
    try {
      return { outcome: deps.sharing.choose(uiId, requestId, sourceId, audio) }
    } catch (error) {
      if (error instanceof ShareRejection) {
        throw new IpcRejection('invalid-request', 'not a source the picker offered')
      }
      throw error
    }
  })

  // Cancelling and stopping are always allowed: they can only refuse or end something.
  router.handle('screen-share:cancel', ({ requestId }, { senderId }) => {
    deps.sharing.cancel(windowOf(senderId), requestId)
  })

  router.handle('screen-share:stop', ({ tabId }, { senderId }) => {
    deps.sharing.stop(windowOf(senderId), tabId)
  })

  router.handle('screen-share:open-system-settings', ({ requestId }, { senderId }) => {
    deps.sharing.openSystemSettings(focusedWindowOf(senderId), requestId)
  })
}
