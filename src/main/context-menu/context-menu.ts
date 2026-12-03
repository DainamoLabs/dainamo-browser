import {
  clipboard,
  Menu,
  type BrowserWindow,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron'
import type { SearchEngine } from '@shared/search-engines'
import type { TabGroupId, TabId } from '@shared/ipc/contract'
import { isTabGroupColor } from '@shared/tab-groups'
import { TAB_ORGANIZER_LIMITS } from '@shared/tab-organizer'
import type { Logger } from '../logging'
import { isPrintablePage } from '../tabs/print-guard'
import type { Tab } from '../tabs/tab'
import type { TabManager } from '../tabs/tab-manager'
import {
  actsOnDocument,
  type AiMenuRequest,
  buildContextMenu,
  buildTabContextMenu,
  buildTabGroupContextMenu,
  type ContextAction,
  type ContextMenuContext,
  type ContextMenuEntry,
  type MenuEntry,
  type TabGroupMenuAction,
  type TabMenuAction,
} from './context-menu-items'

/**
 * Native context menus (docs/architecture.md, "Context menus"). Only tab webContents and
 * the browser UI get them; what they contain comes from `context-menu-items.ts`. Every label
 * made from page text is sanitized there; actions use data captured when the menu opened,
 * and those that act on the live page run only if it still shows the same document.
 */

export interface PageContextMenuDeps {
  /** The window the menu opens over. */
  readonly window: BrowserWindow
  /** The tab whose page `contentsId` is (looked up when the menu opens and when it acts). */
  readonly tabOf: (contentsId: number) => Tab | undefined
  /** Opens `url` in a background tab next to the tab of `contentsId`, like a middle click. */
  readonly openInBackground: (contentsId: number, url: string) => void
  readonly searchEngine: () => SearchEngine
  readonly askWhereToSave: () => boolean
  /** "Inspect" (DevTools for the page): unpackaged runs only. */
  readonly allowInspect: boolean
  /** Prints the page of the tab with webContents `contentsId` (D-045). */
  readonly print: (contentsId: number) => void
  /** A private window: words are never added to the dictionary (D-051). */
  readonly isPrivate: boolean
  /**
   * The AI sidebar's page actions (P2-3): the language "Translate to …" names, and running a
   * chosen item for the page of tab webContents `contentsId`. Absent: no AI items.
   */
  readonly ai?: {
    readonly language: () => string
    readonly run: (contentsId: number, request: AiMenuRequest) => void
  }
  readonly log: Logger
}

/** Menu entries as a native menu template; `run` performs a clicked item's action. */
function contextTemplate(
  entries: readonly ContextMenuEntry[],
  run: (action: ContextAction) => void,
): MenuItemConstructorOptions[] {
  return entries.map((entry): MenuItemConstructorOptions => {
    if (entry.type === 'separator') return { type: 'separator' }
    if (entry.type === 'submenu') {
      return { id: entry.id, label: entry.label, submenu: contextTemplate(entry.items, run) }
    }
    return {
      id: entry.id,
      label: entry.label,
      enabled: entry.enabled,
      click: () => {
        run(entry.action)
      },
    }
  })
}

function popup(
  entries: readonly ContextMenuEntry[],
  window: BrowserWindow,
  run: (action: ContextAction) => void,
): void {
  if (entries.length === 0) return
  showMenu(contextTemplate(entries, run), window)
}

/** Pops `template` up over `window` (at the pointer). */
function showMenu(template: MenuItemConstructorOptions[], window: BrowserWindow): void {
  Menu.buildFromTemplate(template).popup({ window })
}

/** Runs an edit command on `contents` (the focused field of its page). */
function edit(contents: WebContents, command: Extract<ContextAction, { kind: 'edit' }>['command']) {
  switch (command) {
    case 'undo':
      contents.undo()
      return
    case 'redo':
      contents.redo()
      return
    case 'cut':
      contents.cut()
      return
    case 'copy':
      contents.copy()
      return
    case 'paste':
      contents.paste()
      return
    case 'pasteAndMatchStyle':
      contents.pasteAndMatchStyle()
      return
    case 'selectAll':
      contents.selectAll()
      return
  }
}

/** Actions both kinds of menu share; false for the ones only a tab's page can run. */
function runCommon(
  contents: WebContents,
  action: ContextAction,
  log: Logger,
  canLearnWords: boolean,
): boolean {
  switch (action.kind) {
    case 'copy-text':
      clipboard.writeText(action.text).catch((error: unknown) => {
        log.error('could not copy to the clipboard', { error })
      })
      return true
    case 'edit':
      edit(contents, action.command)
      return true
    case 'replace-misspelling':
      contents.replaceMisspelling(action.word)
      return true
    case 'add-to-dictionary':
      if (!canLearnWords) {
        log.warn('refused to add a word to the dictionary from a private window')
        return true
      }
      // Electron writes the word to the profile's custom dictionary and, on macOS, to the
      // user's system dictionary too (D-038).
      if (!contents.session.addWordToSpellCheckerDictionary(action.word)) {
        log.warn('could not add a word to the spelling dictionary')
      }
      return true
    default:
      return false
  }
}

/** The tab page's context menu: links, images, selections, fields and the page itself. */
export function attachPageContextMenu(
  contents: WebContents,
  deps: PageContextMenuDeps,
): () => void {
  const listener = (_event: Electron.Event, params: ContextMenuParams) => {
    const tab = deps.tabOf(contents.id)
    if (tab === undefined) return
    const state = tab.snapshot()
    const context: ContextMenuContext = {
      surface: 'page',
      canGoBack: state.canGoBack,
      canGoForward: state.canGoForward,
      searchEngine: deps.searchEngine(),
      askWhereToSave: deps.askWhereToSave(),
      allowInspect: deps.allowInspect,
      canPrint: state.error === null && !state.isCrashed && isPrintablePage(state.url),
      canLearnWords: !deps.isPrivate,
      // Web pages only (D-121): never Dainamo's own pages, an error panel or a crash.
      ai:
        deps.ai !== undefined &&
        state.error === null &&
        !state.isCrashed &&
        /^https?:/i.test(tab.committedUrl)
          ? {
              language: deps.ai.language(),
              // The frame the menu opened in: a top frame has no parent (null: gone).
              topFrame: params.frame !== null && params.frame.parent === null,
            }
          : null,
    }
    const document = tab.document
    popup(buildContextMenu(params, context), deps.window, (action) => {
      const current = deps.tabOf(contents.id)
      if (current === undefined || contents.isDestroyed()) return
      if (actsOnDocument(action) && current.document !== document) {
        deps.log.info('ignored a context menu item: the page changed since the menu opened', {
          tabId: current.id,
          action: action.kind,
        })
        return
      }
      try {
        runPageAction(contents, current, action, deps)
      } catch (error) {
        deps.log.error('context menu item failed', {
          tabId: current.id,
          action: action.kind,
          error,
        })
      }
    })
  }
  contents.on('context-menu', listener)
  return () => {
    if (!contents.isDestroyed()) contents.off('context-menu', listener)
  }
}

function runPageAction(
  contents: WebContents,
  tab: Tab,
  action: ContextAction,
  deps: PageContextMenuDeps,
): void {
  if (runCommon(contents, action, deps.log, !deps.isPrivate)) return
  switch (action.kind) {
    case 'open-in-background':
      deps.openInBackground(contents.id, action.url)
      return
    case 'save-url':
      // The user asked for this download: it must not count against (or be refused by)
      // the page's automatic-download budget (D-028).
      tab.downloadBudget.userRequested(action.url)
      contents.downloadURL(action.url)
      return
    case 'copy-image-at':
      contents.copyImageAt(action.x, action.y)
      return
    case 'navigate':
      if (action.command === 'back') tab.goBack()
      else if (action.command === 'forward') tab.goForward()
      else tab.reload()
      return
    case 'inspect':
      if (deps.allowInspect) contents.inspectElement(action.x, action.y)
      return
    case 'print':
      deps.print(contents.id)
      return
    case 'ai':
      deps.ai?.run(contents.id, action.request)
      return
    default:
      return
  }
}

export interface BrowserUiContextMenuDeps {
  readonly window: BrowserWindow
  readonly searchEngine: () => SearchEngine
  /** A private window: words typed there are never added to the dictionary (D-051). */
  readonly isPrivate: boolean
  readonly log: Logger
}

/**
 * The browser UI's own context menu: editing and spelling for its fields (the address bar,
 * the find bar). The tab strip shows its own menu (`showTabContextMenu`) and suppresses this
 * one.
 */
export function attachBrowserUiContextMenu(
  contents: WebContents,
  deps: BrowserUiContextMenuDeps,
): () => void {
  const listener = (_event: Electron.Event, params: ContextMenuParams) => {
    const context: ContextMenuContext = {
      surface: 'browser-ui',
      canGoBack: false,
      canGoForward: false,
      searchEngine: deps.searchEngine(),
      askWhereToSave: false,
      allowInspect: false,
      canPrint: false,
      canLearnWords: !deps.isPrivate,
    }
    popup(buildContextMenu(params, context), deps.window, (action) => {
      if (contents.isDestroyed()) return
      try {
        if (!runCommon(contents, action, deps.log, !deps.isPrivate)) {
          deps.log.warn('ignored a page-only context menu item in the browser UI', {
            action: action.kind,
          })
        }
      } catch (error) {
        deps.log.error('context menu item failed', { action: action.kind, error })
      }
    })
  }
  contents.on('context-menu', listener)
  return () => {
    if (!contents.isDestroyed()) contents.off('context-menu', listener)
  }
}

export interface TabContextMenuDeps {
  readonly window: BrowserWindow
  readonly manager: TabManager
  /** A closed tab can be reopened. */
  readonly canReopen: () => boolean
  /** Runs "reopen closed tab" in this window (the command registry). */
  readonly reopenClosedTab: () => void
  /** Moves the tab to a new window of the same kind, keeping its page (D-048). */
  readonly moveToNewWindow: (tabId: TabId) => void
  /** The window's muted sites (D-067): the profile's, or a private window's overlay. */
  readonly mutedSites: {
    isMuted(origin: string): boolean
    setMuted(origin: string, muted: boolean): Promise<void>
  }
  /**
   * "Organize Tabs with AI…" (P3-4): how many tabs it could group (enabled from 2), and
   * running it for this window. Absent: no item.
   */
  readonly organize?: {
    readonly count: () => number
    readonly run: () => void
  }
  readonly log: Logger
}

/** Menu entries as a native menu template; `run` performs a clicked item's action. */
function menuTemplate<A extends string>(
  entries: readonly MenuEntry<A>[],
  run: (action: A) => void,
): MenuItemConstructorOptions[] {
  const item = (entry: Exclude<MenuEntry<A>, { type: 'separator' | 'submenu' }>, radio: boolean) =>
    ({
      id: entry.id,
      label: entry.label,
      enabled: entry.enabled,
      ...(radio ? { type: 'radio', checked: entry.checked === true } : {}),
      click: () => {
        run(entry.id)
      },
    }) satisfies MenuItemConstructorOptions
  return entries.map((entry): MenuItemConstructorOptions => {
    if (entry.type === 'separator') return { type: 'separator' }
    if (entry.type === 'submenu') {
      const radio = entry.items.some((child) => child.checked !== undefined)
      return {
        id: entry.id,
        label: entry.label,
        submenu: entry.items.map((child) => item(child, radio)),
      }
    }
    return item(entry, false)
  })
}

/** The tab strip's menu for `tabId` (the browser UI asked with `tabs:show-context-menu`). */
export function showTabContextMenu(tabId: TabId, deps: TabContextMenuDeps): void {
  const { manager } = deps
  if (manager.indexOf(tabId) === -1) return
  const site = manager.siteOf(tabId)
  const entries = buildTabContextMenu({
    othersToClose: manager.othersOf(tabId).length,
    rightToClose: manager.rightOf(tabId).length,
    canReopen: deps.canReopen(),
    canMove: manager.size > 1,
    pinned: manager.isPinned(tabId),
    muted: manager.isMuted(tabId),
    groupId: manager.groupOf(tabId),
    groups: manager.groups(),
    site: site === null ? null : { muted: deps.mutedSites.isMuted(site) },
    ...(deps.organize !== undefined && {
      organize: { enabled: deps.organize.count() >= TAB_ORGANIZER_LIMITS.minTabs },
    }),
  })
  const run = (action: TabMenuAction) => {
    // The tab may have closed while the menu was open.
    if (!manager.has(tabId) && action !== 'reopen-closed') return
    if (action.startsWith('add-to-group:')) {
      const groupId = Number(action.slice('add-to-group:'.length))
      // Groups are checked again: one may have gone while the menu was open.
      if (manager.group(groupId) !== undefined) manager.addToGroup(tabId, groupId)
      return
    }
    switch (action) {
      case 'new-tab-to-right':
        manager.create({ index: manager.indexOf(tabId) + 1 })
        return
      case 'new-group':
        manager.createGroup([tabId])
        return
      case 'remove-from-group':
        manager.removeFromGroup(tabId)
        return
      case 'organize-tabs':
        // The user's click in main's own menu: the one way a suggestion starts (D-150).
        deps.organize?.run()
        return
      case 'mute-site':
      case 'unmute-site':
        // The site the menu was opened for (the tab may have navigated since).
        if (site !== null) {
          deps.mutedSites.setMuted(site, action === 'mute-site').catch((error: unknown) => {
            deps.log.error('could not change a muted site', { error })
          })
        }
        return
      case 'reload':
        manager.reload(tabId)
        return
      case 'duplicate':
        manager.duplicate(tabId)
        return
      case 'move-to-new-window':
        deps.moveToNewWindow(tabId)
        return
      case 'pin':
      case 'unpin':
        manager.setPinned(tabId, action === 'pin')
        return
      case 'mute':
      case 'unmute':
        manager.setMuted(tabId, action === 'mute')
        return
      case 'close':
        manager.close(tabId)
        return
      case 'close-others':
        manager.closeOthers(tabId)
        return
      case 'close-to-right':
        manager.closeToRight(tabId)
        return
      case 'reopen-closed':
        deps.reopenClosedTab()
        return
    }
  }
  const template = menuTemplate(entries, (action) => {
    try {
      run(action)
    } catch (error) {
      deps.log.error('tab menu item failed', { tabId, action, error })
    }
  })
  showMenu(template, deps.window)
}

export interface TabGroupContextMenuDeps {
  readonly window: BrowserWindow
  readonly manager: TabManager
  /** Asks the browser UI to show the group's name editor (`tab-groups:edit`). */
  readonly rename: (groupId: TabGroupId) => void
  /** Moves the group's tabs to a new window of the same kind, keeping their pages. */
  readonly moveToNewWindow: (groupId: TabGroupId) => void
  readonly log: Logger
}

/** A group chip's menu (the browser UI asked with `tab-groups:show-context-menu`; D-064). */
export function showTabGroupContextMenu(groupId: TabGroupId, deps: TabGroupContextMenuDeps): void {
  const { manager } = deps
  const group = manager.group(groupId)
  if (group === undefined) return
  const entries = buildTabGroupContextMenu({
    color: group.color,
    canMove: manager.groupMembers(groupId).length < manager.size,
  })
  const run = (action: TabGroupMenuAction) => {
    // The group may have gone while the menu was open.
    if (manager.group(groupId) === undefined) return
    if (action.startsWith('color:')) {
      const color = action.slice('color:'.length)
      if (isTabGroupColor(color)) manager.updateGroup(groupId, { color })
      return
    }
    switch (action) {
      case 'rename':
        deps.rename(groupId)
        return
      case 'new-tab-in-group': {
        const last = manager.groupMembers(groupId).at(-1)
        if (manager.group(groupId)?.collapsed === true) {
          manager.updateGroup(groupId, { collapsed: false })
        }
        manager.create(
          last === undefined ? { groupId } : { index: manager.indexOf(last) + 1, groupId },
        )
        return
      }
      case 'move-group-to-new-window':
        deps.moveToNewWindow(groupId)
        return
      case 'ungroup':
        manager.ungroup(groupId)
        return
      case 'close-group':
        manager.closeGroup(groupId)
        return
    }
  }
  const template = menuTemplate(entries, (action) => {
    try {
      run(action)
    } catch (error) {
      deps.log.error('tab group menu item failed', { groupId, action, error })
    }
  })
  showMenu(template, deps.window)
}
