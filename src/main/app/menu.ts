import { app, Menu, type MenuItemConstructorOptions } from 'electron'

/** Browser commands the menu triggers, in the window (by id) it was used from, if any. */
export interface MenuCommands {
  /** Bookmarks the active tab and shows its bookmark editor. */
  bookmarkActiveTab(windowId: number | undefined): void
  showHistory(windowId: number | undefined): void
  showBookmarks(windowId: number | undefined): void
}

/** Menu item ids, so tests can trigger them. */
export const MENU_ITEM_IDS = {
  bookmarkTab: 'bookmark-tab',
  showBookmarks: 'show-bookmarks',
  showHistory: 'show-history',
} as const

/**
 * The application menu. Electron's default menu exposes Reload and Toggle Developer Tools
 * for the trusted browser UI, so it is replaced. Developer tools stay available in
 * unpackaged (development) builds only. Menu accelerators work whichever webContents has
 * focus, page content included, so Cmd/Ctrl+D lives here until the command registry (M9).
 */
export function installApplicationMenu(commands: MenuCommands): void {
  const isMac = process.platform === 'darwin'
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' } as const] : [{ role: 'fileMenu' } as const]),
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
