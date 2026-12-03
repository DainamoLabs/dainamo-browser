import {
  app,
  BrowserWindow,
  dialog,
  nativeTheme,
  type BrowserWindowConstructorOptions,
  type Rectangle,
} from 'electron'
import type { Platform } from '@shared/platform'
import { parsePlatform } from '@shared/platform'
import { TITLE_BAR_HEIGHT } from '@shared/window-chrome'
import { currentThemeColors, titleBarOverlayOf, type ThemeColors } from '../app/theme'
import type { ContentsRegistry } from '../app/contents-registry'
import { buildPaths } from '../app/paths'
import type { WindowContent, WindowKind } from '../commands/browser-commands'
import type { CommandRegistry } from '../commands/command-registry'
import { attachKeyboardShortcuts } from '../commands/keyboard-dispatcher'
import {
  attachBrowserUiContextMenu,
  attachPageContextMenu,
  showTabContextMenu,
  showTabGroupContextMenu,
} from '../context-menu/context-menu'
import type { AiMenuRequest } from '../context-menu/context-menu-items'
import { organizableCount } from '../ai/tab-organizer/window-tabs'
import { windowStateOf } from '../ipc/handlers/window'
import type { IpcRouter } from '../ipc/router'
import { createLogger, privateLogger, type Logger } from '../logging'
import { BROWSER_UI_URL, SUGGESTIONS_URL } from '../protocols/internal-routes'
import { secureWebPreferences } from '../security/web-preferences'
import { externalApps } from '../navigation/external-apps'
import type { TabGroupId, TabId } from '@shared/ipc/contract'
import type { SearchEngine } from '@shared/search-engines'
import type { BookmarkService } from '../services/bookmarks'
import type { VisitRecorder } from '../services/history'
import type { MutedSites } from '../services/muted-sites'
import { sessionSignature } from '../services/session'
import { createSuggestionOverlay } from '../suggestions/suggestion-overlay'
import type { SuggestionProvider } from '../suggestions/suggestion-provider'
import { SuggestionSession } from '../suggestions/suggestion-session'
import type { FaviconLoader } from '../tabs/favicon-loader'
import { TabManager, tabForContents, type ClosedTab } from '../tabs/tab-manager'
import { choseLeave, LEAVE_DIALOG } from '../tabs/unload-policy'
import type { LeaveOnQuit } from './leave-on-quit'
import { DEFAULT_WINDOW_SIZE, MIN_WINDOW_SIZE, type WindowState } from './window-placement'

/**
 * Platform title-bar treatment (docs/architecture.md, "Window chrome"). Every platform uses
 * a hidden title bar with native window controls and the Window Controls Overlay CSS
 * variables, so the browser UI can lay the tab strip out around the controls. The overlay
 * takes the theme's frame colors (`installTheme` repaints it when the theme changes).
 */
export function titleBarOptions(
  platform: Platform,
  colors: ThemeColors,
): BrowserWindowConstructorOptions {
  if (platform === 'darwin') {
    const buttonHeight = 14
    return {
      titleBarStyle: 'hidden',
      trafficLightPosition: { x: 14, y: Math.round((TITLE_BAR_HEIGHT - buttonHeight) / 2) },
      titleBarOverlay: true,
    }
  }
  return { titleBarStyle: 'hidden', titleBarOverlay: titleBarOverlayOf(colors) }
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
  /** Where visits are recorded; left out for private windows, which record none (D-051). */
  readonly history?: VisitRecorder
  readonly bookmarks: Pick<BookmarkService, 'isBookmarked' | 'onChange'>
  /** "Ask where to save each file" (the context menu's Save Image label). */
  readonly askWhereToSave: () => boolean
  /**
   * Each window's tab strip menu by browser UI webContents id (`tabs:show-context-menu`);
   * the window adds its own and removes it when it closes.
   */
  readonly tabMenus: Map<number, (tabId: TabId) => void>
  /** Each window's group chip menu (`tab-groups:show-context-menu`), like `tabMenus`. */
  readonly groupMenus: Map<number, (groupId: TabGroupId) => void>
  /** Muted sites (D-067): the profile's, or the private browsing session's overlay. */
  readonly mutedSites: Pick<MutedSites, 'isMuted' | 'setMuted'>
  /** Another tab became active (memory may be checked: tab discarding, D-066). */
  readonly onActivity?: () => void
  /** Whether "reopen closed tab" has a tab to reopen. */
  readonly canReopenClosedTab: () => boolean
  /** Address-bar suggestions (D2): where they come from, and removing a history row's page. */
  readonly suggestionProvider: SuggestionProvider
  readonly deleteHistoryUrl: (url: string) => Promise<boolean>
  /** Each window's suggestion session by browser UI webContents id (added, removed on close). */
  readonly suggestionSessions: Map<number, SuggestionSession>
  /** What the window opens with; a new-tab page by default. */
  readonly content?: WindowContent
  /**
   * The tabs changed (opened, closed, moved, activated, navigated, retitled): the session
   * saves and the Window menu shows the new title.
   */
  readonly onTabsChanged?: () => void
  /** The window is about to close; `isLast` if no other browser window is open. */
  readonly onClosing?: (isLast: boolean) => void
  /** A tab was closed by the user or its page: "reopen closed tab" keeps it. */
  readonly onTabClosed?: (closed: ClosedTab) => void
  /**
   * A private window (D-049): its tabs use `partition`, the caller leaves out history and
   * passes a favicon loader that stores nothing, and the browser UI shows the private badge.
   */
  readonly kind?: WindowKind
  /** The session partition of the window's tabs (default: the regular browsing session). */
  readonly partition?: string
  /** Hands a URL this window does not open itself to another window (`TabManager`). */
  readonly openElsewhere?: (url: string) => boolean
  /** "Move tab to new window": opens a window of the same kind adopting the tab (D-048). */
  readonly openWindowWith?: (content: WindowContent) => void
  /** Where the window goes, e.g. offset from the window it was opened from. */
  readonly bounds?: Partial<Rectangle>
  /** Shown maximized or full screen (a restored window, D-063); normal by default. */
  readonly state?: WindowState
  /** The window was focused (or opened): it becomes the most recent one. */
  readonly onFocused?: (windowId: number) => void
  /** The window closed (after its tabs were disposed); `uiContentsId` was its browser UI. */
  readonly onClosed?: (windowId: number, uiContentsId: number) => void
  /** The browser UI's renderer crashed or was killed (a tab drag from it ends, D-065). */
  readonly onUiGone?: (uiContentsId: number) => void
  /**
   * The app's quit flow (D-081): while a quit is under way the window closes without
   * asking its pages again, and Windows' end of session quits without asking.
   */
  readonly leaveOnQuit?: Pick<LeaveOnQuit, 'quitting' | 'systemEnding'>
  /**
   * The page context menu's AI items (P2-3): the language "Translate to …" names, and running
   * one for tab webContents `contentsId` of the window whose browser UI is `uiContentsId`.
   */
  readonly pageAi?: {
    readonly language: () => string
    readonly run: (uiContentsId: number, contentsId: number, request: AiMenuRequest) => void
  }
  /** The window's tabs changed (any state the tab strip shows); `uiContentsId` is its UI. */
  readonly onTabsPublished?: (uiContentsId: number) => void
  /**
   * "Organize Tabs with AI…" in the tab strip's menu (P3-4): runs it for the window whose
   * browser UI is `uiContentsId`. Absent: no item.
   */
  readonly organizeTabs?: (uiContentsId: number) => void
}

/** The window title suffix of a private window (also shown in the Window menu). */
export const PRIVATE_TITLE_SUFFIX = 'Private'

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
  groupMenus,
  mutedSites,
  onActivity,
  canReopenClosedTab,
  suggestionProvider,
  deleteHistoryUrl,
  suggestionSessions,
  content,
  onTabsChanged,
  onClosing,
  onTabClosed,
  kind = 'regular',
  partition,
  openElsewhere,
  openWindowWith,
  bounds,
  state = 'normal',
  onFocused,
  onClosed,
  onUiGone,
  leaveOnQuit,
  pageAi,
  onTabsPublished,
  organizeTabs,
}: MainWindowDeps): BrowserWindow {
  const isPrivate = kind === 'private'
  /** Every logger of a private window hides page addresses and file names (D-051). */
  const loggerFor = (scope: string): Logger =>
    isPrivate ? privateLogger(createLogger(scope)) : createLogger(scope)
  const colors = currentThemeColors(nativeTheme, isPrivate)
  const win = new BrowserWindow({
    width: DEFAULT_WINDOW_SIZE.width,
    height: DEFAULT_WINDOW_SIZE.height,
    ...bounds,
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    show: false,
    backgroundColor: colors.frame,
    title: 'Dainamo Browser',
    ...titleBarOptions(parsePlatform(process.platform), colors),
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
  const contextMenuLog = loggerFor('context-menu')
  const detachUiContextMenu = attachBrowserUiContextMenu(win.webContents, {
    window: win,
    searchEngine,
    isPrivate,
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
    appName: isPrivate ? `${app.getName()} (${PRIVATE_TITLE_SUFFIX})` : app.getName(),
    isPrivate,
    ...(partition !== undefined && { partition }),
    ...(openElsewhere !== undefined && { openElsewhere }),
    externalApps,
    searchTemplate: () => searchEngine().template,
    ...(history !== undefined && { history }),
    isBookmarked: (url) => bookmarks.isBookmarked(url),
    mutedSites,
    // "Leave site?" (D-081): asynchronous, attached to this window; fixed text only.
    confirmLeave: async () => {
      if (win.isDestroyed()) return false
      if (win.isMinimized()) win.restore()
      win.show()
      const { response } = await dialog.showMessageBox(win, {
        ...LEAVE_DIALOG,
        buttons: [...LEAVE_DIALOG.buttons],
      })
      return choseLeave(response)
    },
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
      // An attached page may have gone stale (P2-3): the chat checks.
      onTabsPublished?.(uiContentsId)
      // Another tab became active: the dropdown belonged to the previous one.
      if (snapshot.activeTabId !== publishedActiveId) {
        publishedActiveId = snapshot.activeTabId
        dismissSuggestions()
        onActivity?.()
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
        isPrivate,
        // DevTools for pages in development runs only (docs/security.md).
        allowInspect: !app.isPackaged,
        print: (contentsId) => {
          tabs.printContents(contentsId)
        },
        ...(pageAi !== undefined && {
          ai: {
            language: pageAi.language,
            run: (contentsId: number, request: AiMenuRequest) => {
              pageAi.run(uiContentsId, contentsId, request)
            },
          },
        }),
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
    log: loggerFor('suggestions'),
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
    log: loggerFor('suggestions'),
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
      moveToNewWindow: (moving) => {
        const moved = tabs.release(moving)
        if (moved !== undefined) openWindowWith?.({ moved: { tabs: [moved] } })
      },
      mutedSites,
      ...(organizeTabs !== undefined && {
        organize: {
          count: () => organizableCount(tabs),
          run: () => {
            organizeTabs(uiContentsId)
          },
        },
      }),
      log: contextMenuLog,
    })
  })
  groupMenus.set(uiContentsId, (groupId) => {
    showTabGroupContextMenu(groupId, {
      window: win,
      manager: tabs,
      rename: (editing) => {
        if (!win.isDestroyed()) {
          router.emit(win.webContents, { kind: 'chrome' }, 'tab-groups:edit', { groupId: editing })
        }
      },
      moveToNewWindow: (moving) => {
        const moved = tabs.releaseGroup(moving)
        if (moved !== undefined) openWindowWith?.({ moved })
      },
      log: contextMenuLog,
    })
  })
  // Stars follow bookmarks added or removed anywhere (another window, dainamo://bookmarks).
  const stopWatchingBookmarks = bookmarks.onChange(() => {
    tabs.republish()
  })
  // Before the tabs go away: the session can still save them (the last regular window
  // closing; private windows are never saved).
  // Pages the user acted on are asked before the window closes (D-081): the close waits
  // for them, one at a time, and Stay cancels it.
  let closeConfirmed = false
  let confirmingClose = false
  const leaveLog = loggerFor('leave')
  // Windows: logging off or shutting down. Nothing is asked; the session is saved first.
  const onSessionEnd = () => {
    leaveOnQuit?.systemEnding()
  }
  win.on('session-end', onSessionEnd)
  win.on('close', (event) => {
    if (!closeConfirmed && leaveOnQuit?.quitting !== true && tabs.needsLeaveConfirmation) {
      event.preventDefault()
      if (confirmingClose) return
      confirmingClose = true
      tabs
        .confirmClose()
        .catch((error: unknown) => {
          leaveLog.error('asking pages before closing the window failed', { error })
          return true
        })
        .then((leave) => {
          confirmingClose = false
          if (!leave || win.isDestroyed()) return
          closeConfirmed = true
          win.close()
        })
        .catch((error: unknown) => {
          leaveLog.error('closing the window failed', { error })
        })
      return
    }
    const others = BrowserWindow.getAllWindows().filter(
      (other) =>
        other !== win &&
        !other.isDestroyed() &&
        tabManagers.get(other.webContents.id)?.isPrivate === false,
    )
    onClosing?.(others.length === 0)
  })
  win.once('closed', () => {
    win.off('session-end', onSessionEnd)
    win.off('blur', dismissSuggestions)
    win.off('resize', dismissSuggestions)
    win.off('enter-full-screen', dismissSuggestions)
    win.off('leave-full-screen', dismissSuggestions)
    win.off('focus', focused)
    suggestionSession.dispose()
    suggestionOverlay.dispose()
    suggestionSessions.delete(uiContentsId)
    detachUiShortcuts()
    detachUiContextMenu()
    stopWatchingBookmarks()
    tabManagers.delete(uiContentsId)
    tabMenus.delete(uiContentsId)
    groupMenus.delete(uiContentsId)
    tabs.dispose()
    onTabsChanged?.()
    onClosed?.(windowId, uiContentsId)
  })

  const emitState = () => {
    router.emit(
      win.webContents,
      { kind: 'chrome' },
      'window:state-changed',
      windowStateOf(win, isPrivate),
    )
  }
  const focused = () => {
    onFocused?.(windowId)
  }
  win.on('focus', focused)
  onFocused?.(windowId)
  win.on('maximize', emitState)
  win.on('unmaximize', emitState)
  win.on('enter-full-screen', emitState)
  win.on('leave-full-screen', emitState)
  win.on('focus', emitState)
  win.on('blur', emitState)

  win.once('ready-to-show', () => {
    // At its normal bounds first, so un-maximizing or leaving full screen returns there.
    if (state === 'maximized') win.maximize()
    else if (state === 'fullscreen') win.setFullScreen(true)
    win.show()
  })

  win.webContents.on('render-process-gone', (_event, details) => {
    log.error('browser UI renderer process gone', details)
    onUiGone?.(uiContentsId)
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
  else if ('moved' in content) tabs.adoptMoved(content.moved)
  else tabs.restoreSession(content.session)
  return win
}
