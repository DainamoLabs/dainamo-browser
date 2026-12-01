import { webContents, type WebContents } from 'electron'
import type { Surface } from '@shared/ipc/surface'
import { registerBookmarkHandlers, type TabPageLookup } from '../ipc/handlers/bookmarks'
import type { IpcRouter } from '../ipc/router'
import type { IpcSenderInfo } from '../ipc/surface-resolver'
import type { Logger } from '../logging'
import type { BookmarkService } from '../services/bookmarks'
import type { SettingsService } from '../services/settings'
import type { TabManager } from '../tabs/tab-manager'
import { chooseBookmarkExportPath } from '../windows/file-dialogs'
import { createBookmarkBar, type BookmarkBar } from './bookmark-bar'
import { createBookmarkDragRegistry } from './bookmark-drags'
import { createBookmarkTransfer } from './bookmark-transfer'

export interface BookmarkFeatureDeps {
  readonly router: IpcRouter
  readonly bookmarks: BookmarkService
  readonly settings: Pick<SettingsService, 'get' | 'set' | 'onChange'>
  readonly tabManagers: ReadonlyMap<number, TabManager>
  /** The browser UI webContents id of the window holding the tab `contentsId` (dialogs). */
  readonly windowUiOf: (contentsId: number) => number | undefined
  readonly storedIcon: (pageUrl: string) => Promise<string | null>
  readonly allContents: () => readonly WebContents[]
  readonly resolveSurface: (event: IpcSenderInfo) => Surface | null
  readonly log: Logger
}

/**
 * Bookmark folders, the bookmarks bar and export (D5; imports are in src/main/import): the IPC handlers and the bar's
 * updates. Returns the bar (for the toggle command) and the dispose function.
 */
export function setupBookmarkFeatures(deps: BookmarkFeatureDeps): {
  readonly bar: BookmarkBar
  readonly dispose: () => void
} {
  const { bookmarks, log } = deps
  const bar = createBookmarkBar({
    bookmarks,
    settings: deps.settings,
    storedIcon: deps.storedIcon,
    managerOf: (uiId) => deps.tabManagers.get(uiId),
    router: deps.router,
    allContents: deps.allContents,
    resolveSurface: deps.resolveSurface,
    platform: process.platform,
    log,
  })
  const transfer = createBookmarkTransfer({
    bookmarks,
    chooseExportPath: async (contentsId, defaultName) => {
      const uiId = deps.windowUiOf(contentsId)
      return uiId === undefined ? undefined : chooseBookmarkExportPath(uiId, defaultName)
    },
    log,
  })
  const tabPage: TabPageLookup = (uiId, tabId) => deps.tabManagers.get(uiId)?.pageOf(tabId)
  // Bookmark drags between windows and surfaces (D-084); a renderer's drag goes with it.
  const drags = createBookmarkDragRegistry({
    watchSender: (senderId, events) => {
      const contents = webContents.fromId(senderId)
      if (contents === undefined || contents.isDestroyed()) return undefined
      const navigated = (
        details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
      ) => {
        if (details.isMainFrame && !details.isSameDocument) events.navigated()
      }
      const destroyed = () => {
        events.destroyed()
      }
      contents.on('did-start-navigation', navigated)
      contents.once('destroyed', destroyed)
      return () => {
        if (contents.isDestroyed()) return
        contents.off('did-start-navigation', navigated)
        contents.off('destroyed', destroyed)
      }
    },
  })
  registerBookmarkHandlers(deps.router, { bookmarks, tabPage, transfer, bar, drags })
  const uninstallBar = bar.install()
  return {
    bar,
    dispose: () => {
      uninstallBar()
      drags.dispose()
    },
  }
}
