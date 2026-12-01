import {
  BrowserWindow,
  dialog,
  Menu,
  type KeyboardEvent,
  type MenuItemConstructorOptions,
} from 'electron'
import { MAX_BAR_ITEMS, MAX_MENU_ITEMS } from '@shared/bookmarks'
import { internalUrl } from '@shared/internal-url'
import type { BookmarkBarState, OpenDisposition } from '@shared/ipc/contract'
import type { Surface } from '@shared/ipc/surface'
import { untrustedLine } from '../context-menu/menu-text'
import type { IpcRouter } from '../ipc/router'
import type { IpcSenderInfo } from '../ipc/surface-resolver'
import type { BroadcastTarget } from '../ipc/settings-events'
import { privateLogger, type Logger } from '../logging'
import type { BookmarkService } from '../services/bookmarks'
import type { SettingsService } from '../services/settings'
import type { BookmarkNode } from '../storage/bookmark-repository'
import type { TabManager } from '../tabs/tab-manager'
import { buildBookmarkMenu, type BookmarkMenuEntry } from './bookmark-menu-items'

/** Bookmark changes are coalesced for this long before bars are updated. */
const BAR_UPDATE_DELAY_MS = 50

export interface BookmarkBarDeps {
  readonly bookmarks: Pick<
    BookmarkService,
    'roots' | 'node' | 'children' | 'remove' | 'contentsOf' | 'onChange'
  >
  readonly settings: Pick<SettingsService, 'get' | 'set' | 'onChange'>
  /** The stored favicon of a page, as a data: URL. */
  readonly storedIcon: (pageUrl: string) => Promise<string | null>
  /** The tab manager of the window whose browser UI is `uiContentsId`. */
  readonly managerOf: (uiContentsId: number) => TabManager | undefined
  readonly router: IpcRouter
  /** Every live webContents, for updating each window's bar. */
  readonly allContents: () => readonly BroadcastTarget[]
  readonly resolveSurface: (event: IpcSenderInfo) => Surface | null
  readonly platform: NodeJS.Platform
  readonly log: Logger
}

/**
 * The bookmarks bar (D-054): its state for each browser UI, opening its items through main
 * (http(s) only, by id), and its native menus (folders, "»", right click). Nothing is drawn
 * over the page: menus are native, so no overlay view is needed.
 */
export interface BookmarkBar {
  state(): Promise<BookmarkBarState>
  open(uiContentsId: number, id: number, disposition: OpenDisposition): Promise<void>
  showFolderMenu(uiContentsId: number, id: number, anchor: Anchor): Promise<void>
  showOverflow(uiContentsId: number, fromIndex: number, anchor: Anchor): Promise<void>
  /** `anchor`: below the item (opened from the keyboard); otherwise at the pointer. */
  showContextMenu(uiContentsId: number, id: number, anchor?: Anchor): Promise<void>
  /** Toggles the bar in every window (Cmd/Ctrl+Shift+B, the bar's menu). */
  toggle(): Promise<void>
  /** Starts updating every browser UI's bar when bookmarks or the setting change. */
  install(): () => void
}

export interface Anchor {
  readonly x: number
  readonly y: number
}

/** A bookmark or folder id that is not (or no longer) there. */
export class BarItemGoneError extends Error {
  constructor() {
    super('no such bookmark')
    this.name = 'BarItemGoneError'
  }
}

function windowOf(uiContentsId: number) {
  return BrowserWindow.getAllWindows().find(
    (candidate) => !candidate.isDestroyed() && candidate.webContents.id === uiContentsId,
  )
}

export function createBookmarkBar(deps: BookmarkBarDeps): BookmarkBar {
  const { bookmarks, log } = deps
  const mac = deps.platform === 'darwin'

  /** A private window's messages never carry addresses (D-051). */
  const logFor = (uiContentsId: number): Logger =>
    deps.managerOf(uiContentsId)?.isPrivate === true ? privateLogger(log) : log

  /** Cmd/Ctrl-click opens in a background tab, Shift-click in a new foreground tab. */
  const dispositionOf = (event: KeyboardEvent | undefined): OpenDisposition => {
    if (event === undefined) return 'current'
    if (mac ? event.metaKey === true : event.ctrlKey === true) return 'background-tab'
    if (event.shiftKey === true) return 'new-tab'
    return 'current'
  }

  const state = async (): Promise<BookmarkBarState> => {
    const children = await bookmarks.children(bookmarks.roots.bar, MAX_BAR_ITEMS + 1)
    const shown = children.slice(0, MAX_BAR_ITEMS)
    const items = await Promise.all(
      shown.map(async (node) => ({
        id: node.id,
        kind: node.kind,
        title: node.title,
        url: node.url,
        favicon: node.kind === 'url' ? await deps.storedIcon(node.url) : null,
      })),
    )
    const total =
      children.length > MAX_BAR_ITEMS
        ? (await bookmarks.children(bookmarks.roots.bar)).length
        : children.length
    return {
      visible: deps.settings.get('bookmarksBar.visible'),
      rootId: bookmarks.roots.bar,
      items,
      total,
    }
  }

  /** Opens bookmark `id` in the window of `uiContentsId`; refuses folders and non-web URLs. */
  const open = async (uiContentsId: number, id: number, disposition: OpenDisposition) => {
    const node = await bookmarks.node(id)
    if (node?.kind !== 'url') throw new BarItemGoneError()
    const manager = deps.managerOf(uiContentsId)
    if (manager === undefined) return
    manager.openBookmark(node.url, disposition)
  }

  const openSafely = (uiContentsId: number, id: number, disposition: OpenDisposition) => {
    open(uiContentsId, id, disposition).catch((error: unknown) => {
      logFor(uiContentsId).warn('could not open a bookmark', { id, error })
    })
  }

  /**
   * Shows dainamo://bookmarks on `folderId` in a new tab. From a private window the tab
   * opens in the most recent regular window instead (the manager's `openElsewhere`, D-050).
   */
  const showInManager = (uiContentsId: number, folderId: number | null) => {
    // The page reads the folder from the hash (never sent to the protocol handler).
    const path = folderId === null ? '/' : `/#folder=${folderId}`
    deps.managerOf(uiContentsId)?.create({ url: internalUrl('bookmarks', path) })
  }

  const toTemplate = (
    uiContentsId: number,
    entries: readonly BookmarkMenuEntry[],
  ): MenuItemConstructorOptions[] =>
    entries.map((entry): MenuItemConstructorOptions => {
      switch (entry.type) {
        case 'bookmark':
          return {
            id: `bookmark-${entry.id}`,
            label: entry.label,
            click: (_item, _window, event) => {
              openSafely(uiContentsId, entry.id, dispositionOf(event))
            },
          }
        case 'folder':
          return {
            id: `folder-${entry.id}`,
            label: entry.label,
            submenu: toTemplate(uiContentsId, entry.children),
          }
        case 'show-all':
          return {
            id: `show-all-${entry.folderId}`,
            label: 'Show All in Bookmarks',
            click: () => {
              showInManager(uiContentsId, entry.folderId)
            },
          }
        case 'empty':
          return { id: 'empty', label: '(empty)', enabled: false }
      }
    })

  const popup = (uiContentsId: number, template: MenuItemConstructorOptions[], anchor?: Anchor) => {
    const window = windowOf(uiContentsId)
    if (window === undefined || template.length === 0) return
    Menu.buildFromTemplate(template).popup({
      window,
      ...(anchor !== undefined && { x: anchor.x, y: anchor.y }),
    })
  }

  const load = (folderId: number, limit: number) => bookmarks.children(folderId, limit)

  /** Asks before deleting a folder that holds anything (native dialog). */
  const confirmDelete = async (uiContentsId: number, node: BookmarkNode): Promise<boolean> => {
    if (node.kind !== 'folder') return true
    const contents = await bookmarks.contentsOf(node.id)
    if (contents.bookmarks + contents.folders === 0) return true
    const window = windowOf(uiContentsId)
    if (window === undefined) return false
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning',
      message: `Delete the folder “${untrustedLine(node.title, 60)}”?`,
      detail: `It holds ${contents.bookmarks} bookmark${contents.bookmarks === 1 ? '' : 's'} and ${contents.folders} folder${contents.folders === 1 ? '' : 's'}, which will be deleted too.`,
      buttons: ['Delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    })
    return response === 0
  }

  const contextMenu = async (uiContentsId: number, id: number, anchor?: Anchor) => {
    const node = await bookmarks.node(id)
    if (node?.root !== null) throw new BarItemGoneError()
    const window = windowOf(uiContentsId)
    const run = (action: () => Promise<void> | void) => () => {
      Promise.resolve()
        .then(action)
        .catch((error: unknown) => {
          logFor(uiContentsId).error('bookmark menu item failed', { id, error })
        })
    }
    const separator: MenuItemConstructorOptions = { type: 'separator' }
    const template: MenuItemConstructorOptions[] = [
      ...(node.kind === 'url'
        ? [
            {
              id: 'bookmark-open',
              label: 'Open',
              click: run(() => open(uiContentsId, id, 'current')),
            },
            {
              id: 'bookmark-open-new-tab',
              label: 'Open in New Tab',
              click: run(() => open(uiContentsId, id, 'background-tab')),
            },
            separator,
          ]
        : []),
      {
        id: 'bookmark-edit',
        label: node.kind === 'url' ? 'Edit…' : 'Rename…',
        click: run(async () => {
          // Re-read: the node may have changed while the menu was open.
          const current = await bookmarks.node(id)
          if (current === null || window === undefined || window.isDestroyed()) return
          window.webContents.focus()
          deps.router.emit(window.webContents, { kind: 'chrome' }, 'bookmarks:edit-request', {
            id: current.id,
            kind: current.kind,
            title: current.title,
            url: current.url,
          })
        }),
      },
      {
        id: 'bookmark-delete',
        label: 'Delete',
        click: run(async () => {
          const current = await bookmarks.node(id)
          if (current === null || !(await confirmDelete(uiContentsId, current))) return
          await bookmarks.remove(id)
        }),
      },
      separator,
      {
        id: 'bookmark-manager',
        label: 'Bookmark Manager',
        click: () => {
          showInManager(uiContentsId, null)
        },
      },
      {
        id: 'bookmarks-bar-hide',
        label: 'Hide Bookmarks Bar',
        click: run(() => deps.settings.set('bookmarksBar.visible', false)),
      },
    ]
    popup(uiContentsId, template, anchor)
  }

  const broadcast = (next: BookmarkBarState) => {
    for (const contents of deps.allContents()) {
      try {
        if (contents.isDestroyed()) continue
        const frame = contents.mainFrame
        const surface = deps.resolveSurface({
          sender: { id: contents.id, mainFrame: frame },
          senderFrame: frame,
        })
        if (surface?.kind !== 'chrome') continue
        deps.router.emit(contents, surface, 'bookmarks:bar-changed', next)
      } catch (error) {
        // A renderer that is going away must not stop the others.
        log.warn('could not update a bookmarks bar', { contentsId: contents.id, error })
      }
    }
  }

  return {
    state,
    open,

    async showFolderMenu(uiContentsId, id, anchor) {
      const node = await bookmarks.node(id)
      if (node?.kind !== 'folder') throw new BarItemGoneError()
      const entries = await buildBookmarkMenu(id, await load(id, MAX_MENU_ITEMS + 1), load)
      popup(uiContentsId, toTemplate(uiContentsId, entries), anchor)
    },

    async showOverflow(uiContentsId, fromIndex, anchor) {
      const bar = bookmarks.roots.bar
      const rest = (await bookmarks.children(bar, fromIndex + MAX_MENU_ITEMS + 1)).slice(fromIndex)
      if (rest.length === 0) return
      const entries = await buildBookmarkMenu(bar, rest, load)
      popup(uiContentsId, toTemplate(uiContentsId, entries), anchor)
    },

    showContextMenu: contextMenu,

    async toggle() {
      await deps.settings.set('bookmarksBar.visible', !deps.settings.get('bookmarksBar.visible'))
    },

    install() {
      let timer: NodeJS.Timeout | undefined
      let disposed = false
      const update = () => {
        if (disposed) return
        state()
          .then(broadcast)
          .catch((error: unknown) => {
            log.error('could not read the bookmarks bar', { error })
          })
      }
      const schedule = () => {
        if (timer !== undefined) return
        timer = setTimeout(() => {
          timer = undefined
          update()
        }, BAR_UPDATE_DELAY_MS)
      }
      const stopBookmarks = bookmarks.onChange(schedule)
      // Shown or hidden: at once (the page area changes size).
      const stopSettings = deps.settings.onChange((key) => {
        if (key === 'bookmarksBar.visible') update()
      })
      return () => {
        disposed = true
        clearTimeout(timer)
        stopBookmarks()
        stopSettings()
      }
    },
  }
}
