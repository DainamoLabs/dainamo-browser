import { app, Menu, type KeyboardEvent, type MenuItemConstructorOptions } from 'electron'
import { acceleratorOf, type CommandId } from './bindings'
import type { CommandRegistry } from './command-registry'
import { windowListItems, type ListedWindow } from './window-menu'

/** The open windows for the Window menu on Windows and Linux (macOS lists them itself). */
export interface WindowListSource {
  readonly list: () => readonly ListedWindow[]
  readonly focus: (windowId: number) => void
}

export interface ApplicationMenu {
  /** The windows or their titles changed: the Window menu is rebuilt soon (not on macOS). */
  refresh(): void
  dispose(): void
}

/** Window list changes within this long rebuild the menu once. */
const REFRESH_DELAY_MS = 200

/**
 * The application menu (D-030). Electron's default menu exposes Reload and Toggle Developer
 * Tools for the trusted browser UI, so it is replaced. Developer tools stay available in
 * unpackaged (development) builds only.
 *
 * Browser command items come from the command registry, with their first shortcut as the
 * accelerator. While one of the app's webContents has focus the keyboard dispatcher handles
 * those keys first and consumes them, so the menu only shows them (and handles them when
 * nothing of ours has focus); a duplicate accelerator is ignored by the registry. Each item's
 * id is its command id, so tests can trigger them.
 */
export function installApplicationMenu(
  registry: CommandRegistry,
  windows?: WindowListSource,
): ApplicationMenu {
  const build = (listed: readonly ListedWindow[]) => {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        applicationMenuTemplate(registry, {
          isPackaged: app.isPackaged,
          windows: listed,
          focusWindow: windows?.focus ?? (() => undefined),
        }),
      ),
    )
  }
  build(windows?.list() ?? [])
  // macOS keeps its own window list (the windowMenu role); only other platforms rebuild.
  if (registry.platform === 'darwin' || windows === undefined) {
    return { refresh: () => undefined, dispose: () => undefined }
  }
  let timer: NodeJS.Timeout | undefined
  let shown = ''
  return {
    refresh() {
      if (timer !== undefined) return
      timer = setTimeout(() => {
        timer = undefined
        const listed = windows.list()
        const key = JSON.stringify(listed)
        if (key === shown) return
        shown = key
        build(listed)
      }, REFRESH_DELAY_MS)
    },
    dispose() {
      clearTimeout(timer)
      timer = undefined
    },
  }
}

export interface MenuTemplateOptions {
  /** Packaged builds have no Develop menu. */
  readonly isPackaged: boolean
  /** Windows and Linux: the open windows, listed in the Window menu. */
  readonly windows: readonly ListedWindow[]
  readonly focusWindow: (windowId: number) => void
}

/** The application menu's template (pure but for the command registry's definitions). */
export function applicationMenuTemplate(
  registry: CommandRegistry,
  options: MenuTemplateOptions,
): MenuItemConstructorOptions[] {
  const isMac = registry.platform === 'darwin'

  const item = (id: CommandId): MenuItemConstructorOptions => {
    const [binding] = registry.definition(id).bindings
    return {
      id,
      label: registry.definition(id).label,
      ...(binding !== undefined && { accelerator: acceleratorOf(binding) }),
      click: (_item, window, event) => {
        // Programmatic clicks (`item.click()`) come without an event.
        const byAccelerator = (event as KeyboardEvent | undefined)?.triggeredByAccelerator === true
        registry.run(id, { windowId: window?.id }, byAccelerator ? 'menu-accelerator' : 'menu')
      },
    }
  }
  const separator: MenuItemConstructorOptions = { type: 'separator' }

  // Edit: the standard roles (as Electron's editMenu role), plus Find (D-037).
  const editMenu: MenuItemConstructorOptions = {
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      separator,
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      ...(isMac
        ? [
            { role: 'pasteAndMatchStyle' } as const,
            { role: 'delete' } as const,
            { role: 'selectAll' } as const,
          ]
        : [{ role: 'delete' } as const, separator, { role: 'selectAll' } as const]),
      separator,
      item('find'),
      item('find-next'),
      item('find-previous'),
      ...(isMac
        ? [
            separator,
            {
              label: 'Speech',
              submenu: [{ role: 'startSpeaking' } as const, { role: 'stopSpeaking' } as const],
            },
          ]
        : []),
    ],
  }

  const tabItems = [
    item('new-tab'),
    item('new-window'),
    item('new-private-window'),
    separator,
    item('focus-address-bar'),
    separator,
    item('close-tab'),
    separator,
    item('print'),
  ]
  // The standard app (macOS) and File menus, with Settings where each platform expects it.
  const appMenu: MenuItemConstructorOptions[] = isMac
    ? [
        {
          role: 'appMenu',
          submenu: [
            { role: 'about' },
            separator,
            item('show-settings'),
            separator,
            { role: 'services' },
            separator,
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            separator,
            { role: 'quit' },
          ],
        },
        { label: 'File', submenu: tabItems },
      ]
    : [
        {
          label: 'File',
          submenu: [...tabItems, separator, item('show-settings'), separator, { role: 'quit' }],
        },
      ]

  const template: MenuItemConstructorOptions[] = [
    ...appMenu,
    editMenu,
    {
      label: 'View',
      submenu: [
        item('reload'),
        item('hard-reload'),
        separator,
        item('zoom-reset'),
        item('zoom-in'),
        item('zoom-out'),
        separator,
        item('toggle-ai-sidebar'),
        separator,
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'History',
      submenu: [
        item('back'),
        item('forward'),
        separator,
        item('show-history'),
        item('show-downloads'),
        separator,
        item('reopen-closed-tab'),
      ],
    },
    {
      label: 'Bookmarks',
      submenu: [
        item('bookmark-tab'),
        separator,
        item('toggle-bookmarks-bar'),
        item('focus-bookmarks-bar'),
        item('show-bookmarks'),
      ],
    },
    ...(options.isPackaged
      ? []
      : [
          {
            label: 'Develop',
            // Its own shortcut: Cmd/Ctrl+R reloads the page, not the browser UI.
            submenu: [
              { role: 'toggleDevTools' },
              { role: 'reload', label: 'Reload Browser UI', accelerator: 'CmdOrCtrl+Alt+R' },
            ],
          } satisfies MenuItemConstructorOptions,
        ]),
    {
      // Built by hand: the Window role's Close item would take Ctrl+W (close tab) elsewhere.
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        ...(isMac ? [{ role: 'zoom' } as const] : []),
        separator,
        item('next-tab'),
        item('previous-tab'),
        ...(isMac ? [separator, { role: 'front' } as const] : []),
        // macOS appends its own list of windows to the windowMenu role (D-048).
        ...(isMac || options.windows.length === 0
          ? []
          : [separator, ...windowListItems(options.windows, options.focusWindow)]),
      ],
      ...(isMac && { role: 'windowMenu' }),
    },
  ]
  return template
}
