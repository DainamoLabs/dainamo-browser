import { app, Menu, type MenuItemConstructorOptions } from 'electron'

/** Browser commands the menu triggers, in the window (by id) it was used from, if any. */
export interface MenuCommands {
  /** Bookmarks the active tab and shows its bookmark editor. */
  bookmarkActiveTab(windowId: number | undefined): void
  showHistory(windowId: number | undefined): void
  showBookmarks(windowId: number | undefined): void
  /** Focuses the window's settings tab, or opens one. */
  showSettings(windowId: number | undefined): void
  /** Focuses the window's downloads tab, or opens one. */
  showDownloads(windowId: number | undefined): void
  /** Reopens the most recently closed tab, with its back/forward list. */
  reopenClosedTab(windowId: number | undefined): void
}

/** Menu item ids, so tests can trigger them. */
export const MENU_ITEM_IDS = {
  bookmarkTab: 'bookmark-tab',
  showBookmarks: 'show-bookmarks',
  showHistory: 'show-history',
  showSettings: 'show-settings',
  showDownloads: 'show-downloads',
  reopenClosedTab: 'reopen-closed-tab',
} as const

/**
 * The application menu. Electron's default menu exposes Reload and Toggle Developer Tools
 * for the trusted browser UI, so it is replaced. Developer tools stay available in
 * unpackaged (development) builds only. Menu accelerators work whichever webContents has
 * focus, page content included, so Cmd/Ctrl+D, Cmd/Ctrl+Shift+T and the downloads shortcut
 * live here until the command registry (M9).
 */
export function installApplicationMenu(commands: MenuCommands): void {
  const isMac = process.platform === 'darwin'
  const settings: MenuItemConstructorOptions = {
    id: MENU_ITEM_IDS.showSettings,
    label: isMac ? 'Settings…' : 'Settings',
    accelerator: 'CmdOrCtrl+,',
    click: (_item, window) => {
      commands.showSettings(window?.id)
    },
  }
  // The standard app (macOS) and File menus, with Settings where each platform expects it.
  const firstMenu: MenuItemConstructorOptions = isMac
    ? {
        role: 'appMenu',
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          settings,
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      }
    : { role: 'fileMenu', submenu: [settings, { type: 'separator' }, { role: 'quit' }] }
  const template: MenuItemConstructorOptions[] = [
    firstMenu,
    { role: 'editMenu' },
    {
      label: 'History',
      submenu: [
        {
          id: MENU_ITEM_IDS.showHistory,
          label: 'Show Full History',
          click: (_item, window) => {
            commands.showHistory(window?.id)
          },
        },
        {
          id: MENU_ITEM_IDS.showDownloads,
          label: 'Show Downloads',
          accelerator: isMac ? 'Cmd+Shift+J' : 'Ctrl+J',
          click: (_item, window) => {
            commands.showDownloads(window?.id)
          },
        },
        { type: 'separator' },
        {
          id: MENU_ITEM_IDS.reopenClosedTab,
          label: 'Reopen Closed Tab',
          accelerator: 'CmdOrCtrl+Shift+T',
          click: (_item, window) => {
            commands.reopenClosedTab(window?.id)
          },
        },
      ],
    },
    {
      label: 'Bookmarks',
      submenu: [
        {
          id: MENU_ITEM_IDS.bookmarkTab,
          label: 'Bookmark This Tab…',
          accelerator: 'CmdOrCtrl+D',
          click: (_item, window) => {
            commands.bookmarkActiveTab(window?.id)
          },
        },
        { type: 'separator' },
        {
          id: MENU_ITEM_IDS.showBookmarks,
          label: 'Show All Bookmarks',
          click: (_item, window) => {
            commands.showBookmarks(window?.id)
          },
        },
      ],
    },
    ...(app.isPackaged
      ? []
      : [
          {
            label: 'Develop',
            submenu: [{ role: 'toggleDevTools' }, { role: 'reload' }],
          } satisfies MenuItemConstructorOptions,
        ]),
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
