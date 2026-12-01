import { app, BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'
import type { Platform } from '@shared/platform'
import { parsePlatform } from '@shared/platform'
import { TITLE_BAR_HEIGHT } from '@shared/window-chrome'
import type { ContentsRegistry } from '../app/contents-registry'
import { buildPaths } from '../app/paths'
import type { WindowContent } from '../commands/browser-commands'
import type { CommandRegistry } from '../commands/command-registry'
import { attachKeyboardShortcuts } from '../commands/keyboard-dispatcher'
import {
  attachBrowserUiContextMenu,
  attachPageContextMenu,
  showTabContextMenu,
} from '../context-menu/context-menu'
import { windowStateOf } from '../ipc/handlers/window'
import type { IpcRouter } from '../ipc/router'
import { createLogger, type Logger } from '../logging'
import { BROWSER_UI_URL, SUGGESTIONS_URL } from '../protocols/internal-routes'
import { secureWebPreferences } from '../security/web-preferences'
import { externalApps } from '../navigation/external-apps'
import type { TabId } from '@shared/ipc/contract'
import type { SearchEngine } from '@shared/search-engines'
import type { BookmarkService } from '../services/bookmarks'
import type { VisitRecorder } from '../services/history'
import { sessionSignature } from '../services/session'
import { createSuggestionOverlay } from '../suggestions/suggestion-overlay'
import type { SuggestionProvider } from '../suggestions/suggestion-provider'
import { SuggestionSession } from '../suggestions/suggestion-session'
import type { FaviconLoader } from '../tabs/favicon-loader'
import { TabManager, tabForContents, type ClosedTab } from '../tabs/tab-manager'

/** Mirrors --surface-0 and --text-muted in src/renderer/ui/styles/theme.css. */
const FRAME_COLOR = '#0b0b0d'
const FRAME_SYMBOL_COLOR = '#a3a3aa'

/**
 * Platform title-bar treatment (docs/architecture.md, "Window chrome"). Every platform uses
 * a hidden title bar with native window controls and the Window Controls Overlay CSS
 * variables, so the browser UI can lay the tab strip out around the controls.
 */
export function titleBarOptions(platform: Platform): BrowserWindowConstructorOptions {
  if (platform === 'darwin') {
    const buttonHeight = 14
    return {
      titleBarStyle: 'hidden',
      trafficLightPosition: { x: 14, y: Math.round((TITLE_BAR_HEIGHT - buttonHeight) / 2) },
      titleBarOverlay: true,
    }
  }
  return {
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: FRAME_COLOR,
      symbolColor: FRAME_SYMBOL_COLOR,
      height: TITLE_BAR_HEIGHT,
    },
  }
}

export interface MainWindowDeps {
  readonly registry: ContentsRegistry
  readonly router: IpcRouter
  readonly log: Logger
  readonly devServerOrigin: string | undefined
  readonly favicons: FaviconLoader
  /** The address bar's current search engine (from settings). */
  readonly searchEngine: () => SearchEngine
  /** Tab managers by browser UI webContents id, for the tab IPC handlers. */
  readonly tabManagers: Map<number, TabManager>
  /** Browser commands, run by keyboard shortcuts from the UI and every tab (D-030). */
  readonly commands: CommandRegistry
  readonly history: VisitRecorder
  readonly bookmarks: Pick<BookmarkService, 'isBookmarked' | 'onChange'>
  /** "Ask where to save each file" (the context menu's Save Image label). */
  readonly askWhereToSave: () => boolean
  /**
   * Each window's tab strip menu by browser UI webContents id (`tabs:show-context-menu`);
   * the window adds its own and removes it when it closes.
   */
  readonly tabMenus: Map<number, (tabId: TabId) => void>
  /** Whether "reopen closed tab" has a tab to reopen. */
  readonly canReopenClosedTab: () => boolean
  /** Address-bar suggestions (D2): where they come from, and removing a history row's page. */
  readonly suggestionProvider: SuggestionProvider
  readonly deleteHistoryUrl: (url: string) => Promise<boolean>
  /** Each window's suggestion session by browser UI webContents id (added, removed on close). */
  readonly suggestionSessions: Map<number, SuggestionSession>
  /** What the window opens with; a new-tab page by default. */
  readonly content?: WindowContent
  /** The tabs changed (opened, closed, moved, activated, navigated): the session saves. */
  readonly onTabsChanged?: () => void
  /** The window is about to close; `isLast` if no other browser window is open. */
  readonly onClosing?: (isLast: boolean) => void
  /** A tab was closed by the user or its page: "reopen closed tab" keeps it. */
  readonly onTabClosed?: (closed: ClosedTab) => void
}

/** Creates a browser window hosting the trusted browser UI. */
export function createMainWindow({
  registry,
  router,
  log,
  devServerOrigin,
  favicons,
  searchEngine,
  tabManagers,
  commands,
  history,
  bookmarks,
  askWhereToSave,
  tabMenus,
  canReopenClosedTab,
  suggestionProvider,
  deleteHistoryUrl,
  suggestionSessions,
  content,
  onTabsChanged,
  onClosing,
  onTabClosed,
}: MainWindowDeps): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 480,
    minHeight: 360,
    show: false,
    backgroundColor: FRAME_COLOR,
    title: 'Dainamo Browser',
    ...titleBarOptions(parsePlatform(process.platform)),
    webPreferences: secureWebPreferences({ preload: buildPaths.preload.chrome }),
  })
  registry.register(win.webContents, 'browser-ui')
  // The window title follows the active tab, not the browser UI document.
  win.on('page-title-updated', (event) => {
    event.preventDefault()
  })

  const uiContentsId = win.webContents.id
  const windowId = win.id
  // Shortcuts work whichever webContents has focus: the browser UI or any tab's page.
  const detachUiShortcuts = attachKeyboardShortcuts(win.webContents, {
    registry: commands,
    target: 'browser-ui',
    windowId: () => windowId,
  })
  // The browser UI's fields get an edit menu; the tab strip asks for its own over IPC.
  const contextMenuLog = createLogger('context-menu')
  const detachUiContextMenu = attachBrowserUiContextMenu(win.webContents, {
    window: win,
    searchEngine,
    log: contextMenuLog,
  })
  /** The session-relevant state last reported, so other updates schedule no save. */
  let savedSignature = ''
  /** Set once the tab manager exists; tab callbacks only run after that. */
  let suggestions: SuggestionSession | null = null
  let publishedActiveId: TabId | null = null
  /** Set once the overlay exists: keeps the open dropdown above a tab view attached later. */
  let raiseSuggestions = (): void => undefined
  /** The page got the focus: the address-bar dropdown closes, as when clicking a page. */
  const dismissSuggestions = () => {
    suggestions?.dismiss()
  }
  const tabs = new TabManager({
    window: win,
    registry,
    favicons,
    log,
    appName: app.getName(),
    externalApps,
    searchTemplate: () => searchEngine().template,
    history,
    isBookmarked: (url) => bookmarks.isBookmarked(url),
    focusBrowserUi: () => {
      if (!win.isDestroyed()) win.webContents.focus()
    },
    focusAddressBar: () => {
      if (win.isDestroyed()) return
      win.webContents.focus()
      router.emit(win.webContents, { kind: 'chrome' }, 'browser:focus-address-bar', {})
    },
    publish: (snapshot) => {
      if (!win.isDestroyed()) {
        router.emit(win.webContents, { kind: 'chrome' }, 'tabs:state-changed', snapshot)
      }
      // Another tab became active: the dropdown belonged to the previous one.
      if (snapshot.activeTabId !== publishedActiveId) {
        publishedActiveId = snapshot.activeTabId
        dismissSuggestions()
      }
      const signature = sessionSignature(snapshot)
      if (signature === savedSignature) return
      savedSignature = signature
      onTabsChanged?.()
    },
    ...(onTabClosed !== undefined && { onTabClosed }),
    // Tab webContents (popups and restored tabs included); detached when the tab closes.
    onTabContents: (contents) => {
      const detachShortcuts = attachKeyboardShortcuts(contents, {
        registry: commands,
        target: 'tab',
        windowId: () => windowId,
      })
      const detachContextMenu = attachPageContextMenu(contents, {
        window: win,
        tabOf: tabForContents,
        openInBackground: (contentsId, url) => {
          try {
            tabs.openFromTab(contentsId, url, 'background-tab')
          } catch (error) {
            contextMenuLog.warn('could not open a link from the context menu', { error })
          }
        },
        searchEngine,
        askWhereToSave,
        // DevTools for pages in development runs only (docs/security.md).
        allowInspect: !app.isPackaged,
        print: (contentsId) => {
          tabs.printContents(contentsId)
        },
        log: contextMenuLog,
      })
      contents.on('focus', dismissSuggestions)
      return () => {
        if (!contents.isDestroyed()) contents.off('focus', dismissSuggestions)
        detachContextMenu()
        detachShortcuts()
      }
    },
    // E.g. a crashed tab's view replaced while the dropdown is open.
    onViewAttached: () => {
      raiseSuggestions()
    },
    onEmpty: () => {
      // Closing the last tab closes the window, as in other desktop browsers.
      win.close()
    },
  })
  tabManagers.set(uiContentsId, tabs)
  const suggestionOverlay = createSuggestionOverlay({
    window: win,
    registry,
    router,
    url:
      devServerOrigin !== undefined ? `${devServerOrigin}/suggestions/index.html` : SUGGESTIONS_URL,
    log: createLogger('suggestions'),
  })
  const suggestionSession = new SuggestionSession({
    provider: suggestionProvider,
    tabs,
    history: { deleteUrl: deleteHistoryUrl },
    engine: searchEngine,
    overlay: suggestionOverlay,
    onPointer: (pointer) => {
      router.emit(win.webContents, { kind: 'chrome' }, 'suggestions:pointer', pointer)
    },
    onDismissed: () => {
      router.emit(win.webContents, { kind: 'chrome' }, 'suggestions:dismissed', {})
    },
    log: createLogger('suggestions'),
  })
  suggestions = suggestionSession
  raiseSuggestions = () => {
    suggestionOverlay.raise()
  }
  suggestionSessions.set(uiContentsId, suggestionSession)
  // The dropdown sits at fixed coordinates under the address bar: it closes when the window
  // changes size or loses the focus (main decides, since the browser UI cannot tell a click
  // in the overlay from one in another app).
  win.on('blur', dismissSuggestions)
  win.on('resize', dismissSuggestions)
  win.on('enter-full-screen', dismissSuggestions)
  win.on('leave-full-screen', dismissSuggestions)
  // A reloaded browser UI numbers its requests from 1 again.
  const resetSuggestions = () => {
    suggestionSession.reset()
  }
  win.webContents.on('did-navigate', resetSuggestions)
  tabMenus.set(uiContentsId, (tabId) => {
    showTabContextMenu(tabId, {
      window: win,
      manager: tabs,
      canReopen: canReopenClosedTab,
      reopenClosedTab: () => {
        commands.run('reopen-closed-tab', { windowId }, 'menu')
      },
      log: contextMenuLog,
    })
  })
  // Stars follow bookmarks added or removed anywhere (another window, dainamo://bookmarks).
  const stopWatchingBookmarks = bookmarks.onChange(() => {
    tabs.republish()
  })
  // Before the tabs go away: the session can still save them (the last window closing).
  win.on('close', () => {
    const others = BrowserWindow.getAllWindows().filter(
      (other) => other !== win && !other.isDestroyed() && tabManagers.has(other.webContents.id),
    )
    onClosing?.(others.length === 0)
  })
  win.once('closed', () => {
    win.off('blur', dismissSuggestions)
    win.off('resize', dismissSuggestions)
    win.off('enter-full-screen', dismissSuggestions)
    win.off('leave-full-screen', dismissSuggestions)
    suggestionSession.dispose()
    suggestionOverlay.dispose()
    suggestionSessions.delete(uiContentsId)
    detachUiShortcuts()
    detachUiContextMenu()
    stopWatchingBookmarks()
    tabManagers.delete(uiContentsId)
    tabMenus.delete(uiContentsId)
    tabs.dispose()
    onTabsChanged?.()
  })

  const emitState = () => {
    router.emit(win.webContents, { kind: 'chrome' }, 'window:state-changed', windowStateOf(win))
  }
  win.on('maximize', emitState)
  win.on('unmaximize', emitState)
  win.on('enter-full-screen', emitState)
  win.on('leave-full-screen', emitState)
  win.on('focus', emitState)
  win.on('blur', emitState)

  win.once('ready-to-show', () => {
    win.show()
  })

  win.webContents.on('render-process-gone', (_event, details) => {
    log.error('browser UI renderer process gone', details)
  })

  const url =
    devServerOrigin !== undefined ? `${devServerOrigin}/chrome/index.html` : BROWSER_UI_URL
  win
    .loadURL(url)
    .then(() => {
      // Read by the packaged-build smoke test (scripts/smoke-packaged.ts).
      log.info('browser UI loaded')
    })
    .catch((error: unknown) => {
      log.error('failed to load browser UI', { url, error })
    })

  if (content === undefined) tabs.create()
  else if ('url' in content) tabs.create({ url: content.url })
  else tabs.restoreSession(content.session)
  return win
}
