/**
 * Importing bookmarks and history from other browsers (D8, D-069 to D-074, D-087). Main
 * reads the files and passes their bytes to the import sandbox, an OS-sandboxed hidden
 * renderer that parses them; main validates and saves what it sends back in small batches.
 * These bounds are shared by main, the sandbox and the settings page.
 */

/** Browsers Dainamo can import from directly. */
export const IMPORT_BROWSERS = ['chrome', 'firefox', 'safari'] as const
export type ImportBrowser = (typeof IMPORT_BROWSERS)[number]

/** Where an import reads from: a browser on this computer, or a bookmark HTML file. */
export const IMPORT_SOURCES = [...IMPORT_BROWSERS, 'html'] as const
export type ImportSource = (typeof IMPORT_SOURCES)[number]

export const IMPORT_SOURCE_NAMES: Readonly<Record<ImportSource, string>> = {
  chrome: 'Chrome',
  firefox: 'Firefox',
  safari: 'Safari',
  html: 'Bookmarks HTML file',
}

/**
 * A bookmark file (Netscape HTML, Chrome's `Bookmarks` JSON, Safari's `Bookmarks.plist`)
 * larger than this is refused (D-069). Parsing runs in the import sandbox, so the bound
 * protects its memory and time: measured on an Apple-silicon Mac, 100 MB of HTML or JSON
 * parses in about half a second, and a 35 MB Safari plist in under a second.
 */
export const MAX_IMPORT_BYTES = 100 * 1024 * 1024

/**
 * A browser database (`places.sqlite`, Chrome's `History`, Safari's `History.db`) larger
 * than this, with its `-wal` and `-journal` files, is not copied (D-069, D-088). The copy
 * sits in a private temporary folder while main sends it to the import sandbox, and is
 * deleted afterwards. The sandbox's WebAssembly SQLite holds the bytes in its heap before
 * they become an in-memory file, and that heap stops growing at about 2 GB (three 512 MB
 * buffers fit, a fourth does not): 512 MB leaves room for SQLite's own pages.
 */
export const MAX_IMPORT_DATABASE_BYTES = 512 * 1024 * 1024

/** Most bookmarks and folders one import adds (the profile holds at most 100,000). */
export const MAX_IMPORT_ITEMS = 100_000

/** Most history visits one import adds: the newest ones (D-069). */
export const MAX_IMPORT_VISITS = 250_000

/** Bookmarks the import sandbox sends per message (main saves them in batches this size). */
export const IMPORT_BOOKMARK_CHUNK = 1_000

/** History visits the import sandbox sends per message, saved in one transaction each. */
export const IMPORT_VISIT_CHUNK = 500

/** Longest title the import sandbox may send (it cleans and cuts titles to 1,024 first). */
export const MAX_IMPORT_TITLE_LENGTH = 1024

/** What one part of an import (bookmarks or history) could not do. */
export const IMPORT_FAILURES = [
  /** The browser, profile or file is not there (any more). */
  'not-found',
  /** macOS refused to let Dainamo read it (Safari's data needs Full Disk Access). */
  'needs-access',
  /** It could not be read: permissions, or a file the browser is still writing. */
  'unreadable',
  /** It was read but is not what it should be (a damaged or foreign file). */
  'invalid',
  /** Larger than MAX_IMPORT_BYTES or MAX_IMPORT_DATABASE_BYTES. */
  'too-large',
  /** Within the limits, but the import sandbox had no memory left to read it (D-088). */
  'no-memory',
  /** The profile has no room for more bookmarks. */
  'too-many',
  /** The import sandbox stopped or stopped answering. */
  'failed',
] as const
export type ImportFailure = (typeof IMPORT_FAILURES)[number]

/** "2026-11-30" in local time, for folder and file names. */
export function isoDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** The folder an import of `source` goes into, on the bookmarks bar. */
export function importFolderTitle(source: ImportSource, date: Date): string {
  return source === 'html'
    ? `Imported (${isoDate(date)})`
    : `Imported from ${IMPORT_SOURCE_NAMES[source]} (${isoDate(date)})`
}

/**
 * The import sandbox (D-087) gets one MessagePort from main: on this IPC channel to its
 * preload, which hands it to the page in a window message with this data. Nothing else.
 */
export const IMPORT_SANDBOX_PORT_CHANNEL = 'import-sandbox:port'
export const IMPORT_SANDBOX_PORT_MESSAGE = 'dainamo-import-port'
