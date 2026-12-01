import type { ElectronApplication } from '@playwright/test'

type Modifier = 'shift' | 'control' | 'alt' | 'meta'

/** Cmd on macOS, Ctrl elsewhere (the "primary" modifier of the shortcut table). */
export const PRIMARY: Modifier = process.platform === 'darwin' ? 'meta' : 'control'

/**
 * Presses a key in a webContents (by id) the way the OS would deliver it: through
 * `webContents.sendInputEvent`, so it passes `before-input-event` like a real key press
 * while that webContents (a page, or the browser UI) has focus. `keyCode` uses Electron's
 * accelerator key names ('T', 'Tab', '[', '=', 'Escape', …).
 */
export function pressKey(
  app: ElectronApplication,
  contentsId: number,
  keyCode: string,
  modifiers: readonly Modifier[] = [],
): Promise<void> {
  return app.evaluate(
    ({ webContents }, { id, key, mods }) => {
      const contents = webContents.fromId(id)
      if (contents === undefined) throw new Error(`no webContents ${id}`)
      contents.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: mods })
      // Printable keys also produce a character, as a real key press does.
      if (key.length === 1 && mods.every((mod) => mod === 'shift')) {
        contents.sendInputEvent({ type: 'char', keyCode: key, modifiers: mods })
      }
      contents.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers: mods })
    },
    { id: contentsId, key: keyCode, mods: [...modifiers] },
  )
}

/** The webContents id of the active tab's (attached) view in the first window. */
export function activeTabContentsId(app: ElectronApplication): Promise<number> {
  return app.evaluate(({ BrowserWindow }) => {
    const [win] = BrowserWindow.getAllWindows()
    const child = win?.contentView.children.find((view) => 'webContents' in view)
    if (child === undefined) throw new Error('no attached tab view')
    return (child as Electron.WebContentsView).webContents.id
  })
}

/** The browser UI's webContents id (first window). */
export function browserUiContentsId(app: ElectronApplication): Promise<number> {
  return app.evaluate(({ BrowserWindow }) => {
    const [win] = BrowserWindow.getAllWindows()
    if (win === undefined) throw new Error('no window')
    return win.webContents.id
  })
}
