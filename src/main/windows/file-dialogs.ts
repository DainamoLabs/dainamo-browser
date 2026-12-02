import { BrowserWindow, dialog } from 'electron'
import { WALLPAPER_EXTENSIONS } from '../services/wallpaper'
import { createDialogGuard } from './dialog-guard'

/**
 * Native file dialogs for internal pages. The path always comes from the OS dialog, never
 * from a renderer, so a page can only ever use a file or folder the user picked. Each dialog
 * is attached to the window whose browser UI is `uiContentsId`, and resolves to the chosen
 * path, null if the user cancelled, or undefined if there is no such window. A window shows
 * one dialog at a time (throws DialogAlreadyOpenError otherwise), whichever page asked.
 */
const dialogs = createDialogGuard()

function windowOf(uiContentsId: number) {
  return BrowserWindow.getAllWindows().find(
    (candidate) => !candidate.isDestroyed() && candidate.webContents.id === uiContentsId,
  )
}

/** An image for the new-tab wallpaper. */
export async function chooseImageFile(uiContentsId: number): Promise<string | null | undefined> {
  const parent = windowOf(uiContentsId)
  if (parent === undefined) return undefined
  const result = await dialogs.run(parent.id, () =>
    dialog.showOpenDialog(parent, {
      title: 'Choose a wallpaper',
      buttonLabel: 'Choose',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: [...WALLPAPER_EXTENSIONS] }],
    }),
  )
  if (result.canceled) return null
  return result.filePaths[0] ?? null
}

/** A folder for downloads. */
export async function chooseDirectory(
  uiContentsId: number,
  defaultPath: string | undefined,
): Promise<string | null | undefined> {
  const parent = windowOf(uiContentsId)
  if (parent === undefined) return undefined
  const result = await dialogs.run(parent.id, () =>
    dialog.showOpenDialog(parent, {
      title: 'Choose a downloads folder',
      buttonLabel: 'Choose',
      properties: ['openDirectory', 'createDirectory'],
      ...(defaultPath !== undefined && { defaultPath }),
    }),
  )
  if (result.canceled) return null
  return result.filePaths[0] ?? null
}

/** A bookmark file to import (Netscape bookmark HTML). */
export async function chooseBookmarkFile(uiContentsId: number): Promise<string | null | undefined> {
  const parent = windowOf(uiContentsId)
  if (parent === undefined) return undefined
  const result = await dialogs.run(parent.id, () =>
    dialog.showOpenDialog(parent, {
      title: 'Import bookmarks',
      buttonLabel: 'Import',
      properties: ['openFile'],
      filters: [{ name: 'Bookmark files', extensions: ['html', 'htm'] }],
    }),
  )
  if (result.canceled) return null
  return result.filePaths[0] ?? null
}

/** Where to save exported bookmarks. */
export async function chooseBookmarkExportPath(
  uiContentsId: number,
  defaultPath: string,
): Promise<string | null | undefined> {
  const parent = windowOf(uiContentsId)
  if (parent === undefined) return undefined
  const result = await dialogs.run(parent.id, () =>
    dialog.showSaveDialog(parent, {
      title: 'Export bookmarks',
      buttonLabel: 'Export',
      defaultPath,
      filters: [{ name: 'Bookmark files', extensions: ['html'] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    }),
  )
  if (result.canceled || result.filePath === '') return null
  return result.filePath
}

/** Where to save a download ("Ask where to save each file"). */
export async function chooseSavePath(
  uiContentsId: number,
  defaultPath: string,
): Promise<string | null | undefined> {
  const parent = windowOf(uiContentsId)
  if (parent === undefined) return undefined
  const result = await dialogs.run(parent.id, () =>
    dialog.showSaveDialog(parent, {
      title: 'Save download',
      buttonLabel: 'Save',
      defaultPath,
      properties: ['createDirectory'],
    }),
  )
  if (result.canceled || result.filePath === '') return null
  return result.filePath
}

/** A password CSV file to import (D-108). */
export async function chooseLoginImportFile(
  uiContentsId: number,
): Promise<string | null | undefined> {
  const parent = windowOf(uiContentsId)
  if (parent === undefined) return undefined
  const result = await dialogs.run(parent.id, () =>
    dialog.showOpenDialog(parent, {
      title: 'Import passwords',
      buttonLabel: 'Import',
      properties: ['openFile'],
      filters: [{ name: 'CSV files', extensions: ['csv'] }],
    }),
  )
  if (result.canceled) return null
  return result.filePaths[0] ?? null
}

/** Where to save exported passwords (D-108). */
export async function chooseLoginExportPath(
  uiContentsId: number,
  defaultPath: string,
): Promise<string | null | undefined> {
  const parent = windowOf(uiContentsId)
  if (parent === undefined) return undefined
  const result = await dialogs.run(parent.id, () =>
    dialog.showSaveDialog(parent, {
      title: 'Export passwords',
      buttonLabel: 'Export',
      defaultPath,
      filters: [{ name: 'CSV files', extensions: ['csv'] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    }),
  )
  if (result.canceled || result.filePath === '') return null
  return result.filePath
}
