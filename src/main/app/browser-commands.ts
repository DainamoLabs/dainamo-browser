import { BrowserWindow } from 'electron'
import { internalUrl, type InternalHost } from '@shared/internal-url'
import type { IpcRouter } from '../ipc/router'
import type { Logger } from '../logging'
import type { SavedWindow } from '../storage/session-repository'
import type { ClosedTabStack } from '../tabs/closed-tabs'
import type { TabManager } from '../tabs/tab-manager'
import type { MenuCommands } from './menu'

/** What a new browser window opens with: one page, or saved tabs (restore, reopen). */
export type WindowContent = { readonly url: string } | { readonly session: SavedWindow }

export interface BrowserCommandDeps {
  readonly router: IpcRouter
  /** Tab managers by browser UI webContents id. */
  readonly tabManagers: ReadonlyMap<number, TabManager>
  readonly log: Logger
  /** Tabs closed in this run, for "reopen closed tab". */
  readonly closedTabs: ClosedTabStack
  /**
   * Opens a browser window with `content` (macOS keeps the app running with no window; a
   * menu command then opens one).
   */
  readonly openWindow: (content: WindowContent) => void
}

/**
 * Commands from the application menu, run in the window they were invoked from. A menu
 * item clicked without a focused window (or from a test) acts on the first browser window.
 */
export function createBrowserCommands({
  router,
  tabManagers,
  log,
  closedTabs,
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
      openWindow({ url: internalUrl(host) })
      return
    }
    target.manager.create({ url: internalUrl(host) })
  }

  /** Back to the window's open `host` page rather than another copy, else a new one. */
  const showPage = (windowId: number | undefined, host: InternalHost) => {
    if (targetOf(windowId)?.manager.activateInternalPage(host) === true) return
    openPage(windowId, host)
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
      showPage(windowId, 'settings')
    },
    showDownloads: (windowId) => {
      showPage(windowId, 'downloads')
    },
    reopenClosedTab: (windowId) => {
      const closed = closedTabs.pop()
      if (closed === undefined) return
      const target = targetOf(windowId)
      // The tab's window may be gone (its last tab closed it, D-015): it opens in a new one.
      if (target === undefined) openWindow({ session: { tabs: [closed], activeIndex: 0 } })
      else target.manager.reopen(closed)
    },
  }
}
