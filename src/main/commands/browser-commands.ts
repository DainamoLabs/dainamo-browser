import { BrowserWindow } from 'electron'
import { internalUrl, type InternalHost } from '@shared/internal-url'
import type { IpcRouter } from '../ipc/router'
import type { Logger } from '../logging'
import type { SavedWindow } from '../storage/session-repository'
import type { ClosedTabStack } from '../tabs/closed-tabs'
import type { MovedTabs, TabManager } from '../tabs/tab-manager'
import type { WindowOrder } from '../windows/window-order'
import { TAB_NUMBERS, type TabNumber } from './bindings'
import type { CommandContext, CommandHandlers } from './command-registry'

/**
 * What a new browser window opens with: one page, saved tabs (restore, reopen), or a tab
 * moved from another window (D-048).
 */
export type WindowContent =
  { readonly url: string } | { readonly session: SavedWindow } | { readonly moved: MovedTabs }

/** A regular window, or a private one (D-049). */
export type WindowKind = 'regular' | 'private'

export interface BrowserCommandDeps {
  readonly router: IpcRouter
  /** Tab managers by browser UI webContents id. */
  readonly tabManagers: ReadonlyMap<number, TabManager>
  readonly log: Logger
  /** Regular tabs closed in this run, for "reopen closed tab". */
  readonly closedTabs: ClosedTabStack
  /** The private session's closed tabs, while a private window is open (D-049). */
  readonly privateClosedTabs: () => ClosedTabStack | undefined
  /**
   * Opens a browser window of `kind` (regular by default) with `content` (macOS keeps the app
   * running with no window; a menu command then opens one), or a new-tab page without content.
   */
  readonly openWindow: (content?: WindowContent, kind?: WindowKind) => void
  /** Browser windows by recency: a command without a focused window acts on the latest. */
  readonly windowOrder: Pick<WindowOrder, 'mostRecent'>
  /** Shows or hides the bookmarks bar (every window shows the same state). */
  readonly toggleBookmarksBar: () => void
  /** Whether the bookmarks bar is shown and has something to focus (D-077). */
  readonly bookmarksBarFocusable: () => Promise<boolean>
  /** Whether the AI sidebar is open (every window shows the same state). */
  readonly aiSidebarOpen: () => boolean
  readonly setAiSidebarOpen: (open: boolean) => void
}

/**
 * What each browser command does (D-030), run in the window it was invoked from. A command
 * without a focused window (a menu click with none, or a test) acts on the first browser
 * window; window-less commands that open pages open a window.
 */
export function createBrowserCommands({
  router,
  tabManagers,
  log,
  closedTabs,
  privateClosedTabs,
  openWindow,
  windowOrder,
  aiSidebarOpen,
  setAiSidebarOpen,
  toggleBookmarksBar,
  bookmarksBarFocusable,
}: BrowserCommandDeps): CommandHandlers {
  /**
   * The browser UI and tab manager of the window a command applies to: the one it came
   * from, else the focused one, else the most recently focused one.
   */
  const targetOf = ({ windowId }: CommandContext) => {
    const recent = windowOrder.mostRecent()
    const candidate =
      (windowId === undefined ? null : BrowserWindow.fromId(windowId)) ??
      BrowserWindow.getFocusedWindow() ??
      (recent === undefined ? null : BrowserWindow.fromId(recent))
    if (candidate === null || candidate.isDestroyed()) return undefined
    const ui = candidate.webContents
    const manager = tabManagers.get(ui.id)
    return manager === undefined ? undefined : { ui, manager }
  }

  /** Runs `act` with the target window's active tab, if there is one. */
  const withActiveTab =
    (act: (manager: TabManager, tabId: number) => void) => (context: CommandContext) => {
      const target = targetOf(context)
      const tabId = target?.manager.activeTabId ?? null
      if (target !== undefined && tabId !== null) act(target.manager, tabId)
    }

  const withManager = (act: (manager: TabManager) => void) => (context: CommandContext) => {
    const manager = targetOf(context)?.manager
    if (manager !== undefined) act(manager)
  }

  const openPage = (context: CommandContext, host: InternalHost) => {
    const target = targetOf(context)
    if (target === undefined) {
      log.info('no browser window: opening one for an internal page', { host })
      openWindow({ url: internalUrl(host) })
      return
    }
    target.manager.create({ url: internalUrl(host) })
  }

  /** Back to the window's open `host` page rather than another copy, else a new one. */
  const showPage = (context: CommandContext, host: InternalHost) => {
    if (targetOf(context)?.manager.activateInternalPage(host) === true) return
    openPage(context, host)
  }

  /** Opens the active tab's find bar and puts the keyboard focus in it (D-037). */
  const focusFindBar = (context: CommandContext) => {
    const target = targetOf(context)
    const tabId = target?.manager.activeTabId ?? null
    if (target === undefined || tabId === null || !target.manager.openFind(tabId)) return
    // The input takes the keys, so the browser UI needs focus (the page may have it).
    target.ui.focus()
    router.emit(target.ui, { kind: 'chrome' }, 'browser:focus-find-bar', { tabId })
  }

  /** Find next/previous: with nothing to search for yet, it is Find. */
  const findStep = (direction: 'next' | 'previous') => (context: CommandContext) => {
    const target = targetOf(context)
    const tabId = target?.manager.activeTabId ?? null
    if (target === undefined || tabId === null) return
    if (target.manager.hasFindQuery(tabId)) target.manager.stepFind(tabId, direction)
    else focusFindBar(context)
  }

  const selectTab = Object.fromEntries(
    TAB_NUMBERS.map((n) => [
      `select-tab-${n}`,
      withManager((manager) => {
        manager.activateAt(n - 1)
      }),
    ]),
  ) as Record<`select-tab-${TabNumber}`, (context: CommandContext) => void>

  return {
    'new-tab': (context) => {
      const target = targetOf(context)
      if (target === undefined) openWindow()
      else target.manager.create()
    },
    'new-window': () => {
      openWindow()
    },
    'new-private-window': () => {
      openWindow(undefined, 'private')
    },
    'close-tab': withActiveTab((manager, tabId) => {
      manager.close(tabId)
    }),
    'reopen-closed-tab': (context) => {
      const target = targetOf(context)
      // A private window reopens its own session's tabs, a regular one the profile's: a
      // private tab never comes back in a regular window (D-049).
      if (target?.manager.isPrivate === true) {
        const closed = privateClosedTabs()?.pop()
        if (closed !== undefined) target.manager.reopen(closed)
        return
      }
      const closed = closedTabs.pop()
      if (closed === undefined) return
      // The tab's window may be gone (its last tab closed it, D-015): it opens in a new one.
      if (target === undefined) openWindow({ session: { tabs: [closed], activeIndex: 0 } })
      else target.manager.reopen(closed)
    },
    'focus-address-bar': (context) => {
      const target = targetOf(context)
      if (target === undefined) return
      target.ui.focus()
      router.emit(target.ui, { kind: 'chrome' }, 'browser:focus-address-bar', {})
    },
    reload: withActiveTab((manager, tabId) => {
      manager.reload(tabId)
    }),
    'hard-reload': withActiveTab((manager, tabId) => {
      manager.reload(tabId, true)
    }),
    stop: withActiveTab((manager, tabId) => {
      if (manager.isLoading(tabId)) manager.stop(tabId)
    }),
    back: withActiveTab((manager, tabId) => {
      manager.goBack(tabId)
    }),
    forward: withActiveTab((manager, tabId) => {
      manager.goForward(tabId)
    }),
    'next-tab': withManager((manager) => {
      manager.activateRelative(1)
    }),
    'previous-tab': withManager((manager) => {
      manager.activateRelative(-1)
    }),
    ...selectTab,
    'select-last-tab': withManager((manager) => {
      manager.activateLast()
    }),
    'bookmark-tab': (context) => {
      const target = targetOf(context)
      const tabId = target?.manager.activeTabId ?? null
      if (target === undefined || tabId === null) return
      // The editor takes keyboard input, so the browser UI needs focus (the page may have it).
      target.ui.focus()
      router.emit(target.ui, { kind: 'chrome' }, 'browser:edit-bookmark', { tabId })
    },
    'show-bookmarks': (context) => {
      openPage(context, 'bookmarks')
    },
    'toggle-bookmarks-bar': () => {
      toggleBookmarksBar()
    },
    // The UI focuses the bar's tab stop (D-077). A hidden or empty bar has none: the focus
    // stays where it is (in the page) rather than moving to the browser UI for nothing.
    'focus-bookmarks-bar': (context) => {
      const target = targetOf(context)
      if (target === undefined) return
      const { ui } = target
      bookmarksBarFocusable()
        .then((focusable) => {
          if (!focusable || ui.isDestroyed()) return
          ui.focus()
          router.emit(ui, { kind: 'chrome' }, 'browser:focus-bookmarks-bar', {})
        })
        .catch((error: unknown) => {
          log.error('could not focus the bookmarks bar', { error })
        })
    },
    'show-history': (context) => {
      openPage(context, 'history')
    },
    'show-downloads': (context) => {
      showPage(context, 'downloads')
    },
    'show-settings': (context) => {
      showPage(context, 'settings')
    },
    'zoom-in': withActiveTab((manager, tabId) => {
      manager.zoom(tabId, 'in')
    }),
    'zoom-out': withActiveTab((manager, tabId) => {
      manager.zoom(tabId, 'out')
    }),
    'zoom-reset': withActiveTab((manager, tabId) => {
      manager.zoom(tabId, 'reset')
    }),
    // From a page (or with the sidebar closed) the shortcut goes to the chat's input; from
    // the browser UI, where the input may already have the focus, it closes the sidebar (D-118).
    'toggle-ai-sidebar': (context) => {
      const target = targetOf(context)
      const open = aiSidebarOpen()
      const fromUi =
        context.from === 'browser-ui' ||
        (context.from === undefined && target?.ui.isFocused() === true)
      if (open && (fromUi || target === undefined)) {
        setAiSidebarOpen(false)
        return
      }
      if (!open) setAiSidebarOpen(true)
      if (target === undefined) return
      target.ui.focus()
      router.emit(target.ui, { kind: 'chrome' }, 'chat:focus-input', {})
    },
    // The system print dialog for the active tab; one per window at a time (D-045).
    print: withActiveTab((manager, tabId) => {
      manager.print(tabId)
    }),
    find: focusFindBar,
    'find-next': findStep('next'),
    'find-previous': findStep('previous'),
  }
}
