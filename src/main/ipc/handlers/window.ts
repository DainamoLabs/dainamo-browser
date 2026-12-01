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

/** `isPrivateWindow`: whether the window whose browser UI is `uiContentsId` is private. */
export function registerWindowHandlers(
  router: IpcRouter,
  isPrivateWindow: (uiContentsId: number) => boolean,
): void {
  router.handle('window:get-state', (_request, { senderId }) => {
    const sender = webContents.fromId(senderId)
    const win = sender === undefined ? null : BrowserWindow.fromWebContents(sender)
    if (win === null) throw new Error(`no window for webContents ${senderId}`)
    return windowStateOf(win, isPrivateWindow(senderId))
  })
}
