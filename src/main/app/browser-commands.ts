import { BrowserWindow } from 'electron'
import { internalUrl, type InternalHost } from '@shared/internal-url'
import type { IpcRouter } from '../ipc/router'
import type { Logger } from '../logging'
import type { TabManager } from '../tabs/tab-manager'
import type { MenuCommands } from './menu'

export interface BrowserCommandDeps {
  readonly router: IpcRouter
  /** Tab managers by browser UI webContents id. */
  readonly tabManagers: ReadonlyMap<number, TabManager>
  readonly log: Logger
  /**
   * Opens a browser window whose first tab shows `url` (macOS keeps the app running with no
   * window; a menu command then opens one).
   */
  readonly openWindow: (url: string) => void
}

/**
 * Commands from the application menu, run in the window they were invoked from. A menu
 * item clicked without a focused window (or from a test) acts on the first browser window.
 */
export function createBrowserCommands({
  router,
  tabManagers,
  log,
  openWindow,
}: BrowserCommandDeps): MenuCommands {
  /** The browser UI and tab manager of the window a command applies to. */
  const targetOf = (windowId: number | undefined) => {
    const [first] = BrowserWindow.getAllWindows()
    const candidate =
      (windowId === undefined ? null : BrowserWindow.fromId(windowId)) ??
      BrowserWindow.getFocusedWindow() ??
      first
    if (candidate === undefined || candidate.isDestroyed()) return undefined
    const ui = candidate.webContents
    const manager = tabManagers.get(ui.id)
    return manager === undefined ? undefined : { ui, manager }
  }

  const openPage = (windowId: number | undefined, host: InternalHost) => {
    const target = targetOf(windowId)
    if (target === undefined) {
      log.info('no browser window: opening one for an internal page', { host })
      openWindow(internalUrl(host))
      return
    }
    target.manager.create({ url: internalUrl(host) })
  }

  return {
    bookmarkActiveTab(windowId) {
      const target = targetOf(windowId)
      const tabId = target?.manager.activeTabId ?? null
      if (target === undefined || tabId === null) return
      // The editor takes keyboard input, so the browser UI needs focus (the page may have it).
      target.ui.focus()
      router.emit(target.ui, { kind: 'chrome' }, 'browser:edit-bookmark', { tabId })
    },
    showHistory: (windowId) => {
      openPage(windowId, 'history')
    },
    showBookmarks: (windowId) => {
      openPage(windowId, 'bookmarks')
    },
    showSettings: (windowId) => {
      // Like other browsers: back to the open settings page rather than another copy.
      if (targetOf(windowId)?.manager.activateInternalPage('settings') === true) return
      openPage(windowId, 'settings')
    },
  }
}
