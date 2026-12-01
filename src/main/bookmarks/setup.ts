import { homedir } from 'node:os'
import type { WebContents } from 'electron'
import type { Surface } from '@shared/ipc/surface'
import { registerBookmarkHandlers, type TabPageLookup } from '../ipc/handlers/bookmarks'
import type { IpcRouter } from '../ipc/router'
import type { IpcSenderInfo } from '../ipc/surface-resolver'
import type { Logger } from '../logging'
import type { BookmarkService } from '../services/bookmarks'
import type { SettingsService } from '../services/settings'
import type { TabManager } from '../tabs/tab-manager'
import { chooseBookmarkExportPath, chooseBookmarkFile } from '../windows/file-dialogs'
import { createBookmarkBar, type BookmarkBar } from './bookmark-bar'
import { createBookmarkTransfer } from './bookmark-transfer'
import { chromeUserDataDir } from './chrome-bookmarks'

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
  /** The user's home folder (where Chrome's profiles are found); looked up on each use. */
  readonly home?: () => string
  readonly log: Logger
}

/**
 * Bookmark folders, the bookmarks bar and import/export (D5): the IPC handlers and the bar's
 * updates. Returns the bar (for the toggle command) and the dispose function.
 */
export function setupBookmarkFeatures(deps: BookmarkFeatureDeps): {
  readonly bar: BookmarkBar
  readonly dispose: () => void
} {
  const { bookmarks, log } = deps
  const home = deps.home ?? homedir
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
    chooseImportFile: async (contentsId) => {
      const uiId = deps.windowUiOf(contentsId)
      return uiId === undefined ? undefined : chooseBookmarkFile(uiId)
    },
    chooseExportPath: async (contentsId, defaultName) => {
      const uiId = deps.windowUiOf(contentsId)
      return uiId === undefined ? undefined : chooseBookmarkExportPath(uiId, defaultName)
    },
    chromeUserDataDir: () => chromeUserDataDir(process.platform, home(), process.env),
    log,
  })
  const tabPage: TabPageLookup = (uiId, tabId) => deps.tabManagers.get(uiId)?.pageOf(tabId)
  registerBookmarkHandlers(deps.router, { bookmarks, tabPage, transfer, bar })
  return { bar, dispose: bar.install() }
}
