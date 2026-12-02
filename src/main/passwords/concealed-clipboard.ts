/**
 * A copied password, marked so clipboard managers and history leave it out (D-107): the text
 * and the OS's marker go in one `clipboard.write()`, which Electron commits atomically.
 *
 * - macOS: `org.nspasteboard.ConcealedType` (nspasteboard.org), honoured by clipboard
 *   managers that follow that convention. Checked on macOS 26: the pasteboard then holds
 *   the concealed type next to the text.
 * - Windows: `ExcludeClipboardContentFromMonitorProcessing`, which keeps the content out of
 *   clipboard history and cloud sync. Not checked by hand on Windows: CI only sees the text
 *   still copied.
 * - Linux: `x-kde-passwordManagerHint` = `secret`, which KDE's Klipper honours. Other
 *   clipboard managers have no common marker.
 */

/** Electron's name for a raw platform clipboard format. */
export function rawClipboardFormat(name: string): string {
  return `electron application/osclipboard;format="${name}"`
}

/** The marker format and its data for `platform`, if it has one. */
export function concealedMarker(
  platform: NodeJS.Platform,
): { readonly format: string; readonly data: Uint8Array } | undefined {
  switch (platform) {
    case 'darwin':
      return { format: 'org.nspasteboard.ConcealedType', data: new Uint8Array(0) }
    case 'win32':
      // Any data marks it; a DWORD 0, as for the related history formats.
      return { format: 'ExcludeClipboardContentFromMonitorProcessing', data: new Uint8Array(4) }
    case 'linux':
      return { format: 'x-kde-passwordManagerHint', data: new TextEncoder().encode('secret') }
    default:
      return undefined
  }
}

/** The `ClipboardItem` entries for `text`, marked as concealed where `platform` can. */
export function concealedClipboardEntries(
  text: string,
  platform: NodeJS.Platform,
): Record<string, Blob> {
  const marker = concealedMarker(platform)
  return {
    'text/plain': new Blob([text], { type: 'text/plain' }),
    ...(marker !== undefined && { [rawClipboardFormat(marker.format)]: new Blob([marker.data]) }),
  }
}
