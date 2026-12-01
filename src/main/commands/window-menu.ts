import type { MenuItemConstructorOptions } from 'electron'
import { menuLabelText } from '../context-menu/menu-text'

/** An open browser window, as the Window menu lists it. */
export interface ListedWindow {
  /** The BrowserWindow id. */
  readonly id: number
  /**
   * The window title: the active tab's page title (untrusted) and the app name. Never shown
   * for a private window.
   */
  readonly title: string
  readonly isPrivate: boolean
  readonly isFocused: boolean
}

/** Most windows listed; the rest are reached through the OS. */
export const MAX_LISTED_WINDOWS = 30

/** Longest window label, in characters. */
const MAX_LABEL_LENGTH = 70

/**
 * The Window menu's list of open windows on Windows and Linux (macOS lists them itself with
 * the `windowMenu` role). In opening order, the focused one checked. A private window is
 * "Private window N", never its page's title: the application menu is published outside the
 * app (Linux global menus export it over D-Bus). Titles come from pages, so they go through
 * `menuLabelText` (D-058): no invisible or reordering characters, one line, `&` shown as
 * itself. Clicking an item focuses that window (`focus` checks it still exists).
 */
export function windowListItems(
  windows: readonly ListedWindow[],
  focus: (windowId: number) => void,
): MenuItemConstructorOptions[] {
  let privateCount = 0
  return [...windows]
    .sort((a, b) => a.id - b.id)
    .slice(0, MAX_LISTED_WINDOWS)
    .map((win) => {
      const label = win.isPrivate
        ? `Private window ${String(++privateCount)}`
        : menuLabelText(win.title, MAX_LABEL_LENGTH) || 'Dainamo Browser'
      return {
        id: `window-${String(win.id)}`,
        type: 'checkbox',
        label,
        checked: win.isFocused,
        click: () => {
          focus(win.id)
        },
      }
    })
}
