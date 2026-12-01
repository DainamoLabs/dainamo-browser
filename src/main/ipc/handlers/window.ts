import { BrowserWindow, webContents } from 'electron'
import type { WindowState } from '@shared/ipc/contract'
import type { IpcRouter } from '../router'

export function windowStateOf(
  win: Pick<BrowserWindow, 'isMaximized' | 'isFullScreen' | 'isFocused'>,
  isPrivate: boolean,
): WindowState {
  return {
    isMaximized: win.isMaximized(),
    isFullScreen: win.isFullScreen(),
    isFocused: win.isFocused(),
    isPrivate,
  }
}

export interface WindowHandlerDeps {
  /** Whether the window whose browser UI is `uiContentsId` is private. */
  readonly isPrivateWindow: (uiContentsId: number) => boolean
  /** Pops up the application menu over that window at `anchor` (browser UI CSS px). */
  readonly showAppMenu: (uiContentsId: number, anchor: { x: number; y: number }) => void
}

export function registerWindowHandlers(router: IpcRouter, deps: WindowHandlerDeps): void {
  const { isPrivateWindow } = deps
  router.handle('window:show-app-menu', ({ anchor }, { senderId }) => {
    deps.showAppMenu(senderId, anchor)
  })
  router.handle('window:get-state', (_request, { senderId }) => {
    const sender = webContents.fromId(senderId)
    const win = sender === undefined ? null : BrowserWindow.fromWebContents(sender)
    if (win === null) throw new Error(`no window for webContents ${senderId}`)
    return windowStateOf(win, isPrivateWindow(senderId))
  })
}
