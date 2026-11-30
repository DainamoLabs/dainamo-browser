import { BrowserWindow, dialog } from 'electron'
import { WALLPAPER_EXTENSIONS } from '../services/wallpaper'

/**
 * Asks the user for an image file in a native open dialog attached to the window whose
 * browser UI is `uiContentsId`. Resolves to the chosen path, null if they cancelled, or
 * undefined if there is no such window. The path comes from the OS dialog, never from a
 * renderer, so a page can only ever read a file the user picked.
 */
export async function chooseImageFile(uiContentsId: number): Promise<string | null | undefined> {
  const parent = BrowserWindow.getAllWindows().find(
    (candidate) => !candidate.isDestroyed() && candidate.webContents.id === uiContentsId,
  )
  if (parent === undefined) return undefined
  const result = await dialog.showOpenDialog(parent, {
    title: 'Choose a wallpaper',
    buttonLabel: 'Choose',
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: [...WALLPAPER_EXTENSIONS] }],
  })
  if (result.canceled) return null
  return result.filePaths[0] ?? null
}
