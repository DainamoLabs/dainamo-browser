import { app, Menu, type MenuItemConstructorOptions } from 'electron'

/**
 * The application menu. Electron's default menu exposes Reload and Toggle Developer Tools
 * for the trusted browser UI, so it is replaced. Developer tools stay available in
 * unpackaged (development) builds only. Browser commands and shortcuts arrive in M9.
 */
export function installApplicationMenu(): void {
  const isMac = process.platform === 'darwin'
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' } as const] : [{ role: 'fileMenu' } as const]),
    { role: 'editMenu' },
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
