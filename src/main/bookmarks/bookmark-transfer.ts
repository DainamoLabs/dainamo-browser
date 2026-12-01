import { randomBytes } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  MAX_BOOKMARK_DEPTH,
  MAX_BOOKMARK_NODES,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ITEMS,
} from '@shared/bookmarks'
import type {
  BookmarkExportOutcome,
  BookmarkImportOutcome,
  ChromeProfileInfo,
} from '@shared/ipc/contract'
import type { Logger } from '../logging'
import type { BookmarkService } from '../services/bookmarks'
import { BookmarkTreeError, type BookmarkTree } from '../storage/bookmark-repository'
import {
  ChromeBookmarksFormatError,
  isChromeProfileId,
  listChromeProfiles,
  parseChromeBookmarks,
  readBoundedFile,
  readChromeBookmarks,
} from './chrome-bookmarks'
import type { ImportLimits, ParsedBookmarks } from './import-tree'
import { decodeBookmarkFile, parseNetscapeBookmarks, writeNetscapeBookmarks } from './netscape-html'

export interface BookmarkTransferDeps {
  readonly bookmarks: Pick<BookmarkService, 'importTree' | 'exportTree'> & {
    count(): Promise<number>
  }
  /**
   * Native dialogs opened by main for the window of the page with webContents `contentsId`:
   * the chosen path, null when cancelled, undefined without a window. A page never names a
   * path (docs/security.md).
   */
  readonly chooseImportFile: (contentsId: number) => Promise<string | null | undefined>
  readonly chooseExportPath: (
    contentsId: number,
    defaultName: string,
  ) => Promise<string | null | undefined>
  /** Chrome's user data folder on this machine (looked up on each use), or null. */
  readonly chromeUserDataDir: () => string | null
  readonly now?: () => Date
  readonly log: Logger
}

/** Import and export of bookmarks (D-056, D-057), for dainamo://bookmarks. */
export interface BookmarkTransfer {
  importHtml(contentsId: number): Promise<BookmarkImportOutcome>
  exportHtml(contentsId: number): Promise<BookmarkExportOutcome>
  listChromeProfiles(): Promise<ChromeProfileInfo[]>
  importChrome(profile: string): Promise<BookmarkImportOutcome>
}

/** "2026-11-30" in local time, for folder and file names. */
export function isoDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * Writes `data` to `path` atomically: into a temporary file next to it, then renamed over
 * it, so a crash never leaves a half-written file where the user asked for one.
 */
export async function writeFileAtomic(path: string, data: string): Promise<void> {
  const temporary = join(
    dirname(path),
    `.${basename(path)}.${randomBytes(6).toString('hex')}.dainamo-tmp`,
  )
  try {
    await writeFile(temporary, data, { encoding: 'utf8', flag: 'wx', mode: 0o644 })
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

const countTree = (node: BookmarkTree): number =>
  node.kind === 'url' ? 1 : node.children.reduce((sum, child) => sum + countTree(child), 0)

export function createBookmarkTransfer(deps: BookmarkTransferDeps): BookmarkTransfer {
  const now = deps.now ?? (() => new Date())
  const { log } = deps

  /**
   * Limits for one import: within the item cap and what the profile still has room for.
   * Imported folders sit under a new folder on the bar (depth 1), so the import's own top
   * level is depth 2 of the tree.
   */
  const limits = async (): Promise<ImportLimits | null> => {
    const room = MAX_BOOKMARK_NODES - (await deps.bookmarks.count()) - 1
    if (room <= 0) return null
    return { maxItems: Math.min(MAX_IMPORT_ITEMS, room), maxDepth: MAX_BOOKMARK_DEPTH - 2 }
  }

  const store = async (title: string, parsed: ParsedBookmarks): Promise<BookmarkImportOutcome> => {
    if (parsed.bookmarks + parsed.folders === 0) return { outcome: 'empty' }
    try {
      const { folder, bookmarks, folders } = await deps.bookmarks.importTree(title, parsed.tree)
      log.info('imported bookmarks', {
        bookmarks,
        folders,
        skipped: parsed.skipped,
        truncated: parsed.truncated,
      })
      return {
        outcome: 'imported',
        folderId: folder.id,
        title: folder.title,
        bookmarks,
        // The new folder holding the import is not counted.
        folders: folders - 1,
        skipped: parsed.skipped,
        truncated: parsed.truncated,
      }
    } catch (error) {
      if (error instanceof BookmarkTreeError && error.code === 'too-many') {
        return { outcome: 'too-many' }
      }
      throw error
    }
  }

  return {
    async importHtml(contentsId) {
      const path = await deps.chooseImportFile(contentsId)
      if (path === undefined || path === null) return { outcome: 'cancelled' }
      const bytes = await readBoundedFile(path, MAX_IMPORT_BYTES)
      if (bytes === null) return { outcome: 'too-large' }
      const bounds = await limits()
      if (bounds === null) return { outcome: 'too-many' }
      const parsed = parseNetscapeBookmarks(decodeBookmarkFile(bytes), bounds)
      return store(`Imported (${isoDate(now())})`, parsed)
    },

    async exportHtml(contentsId) {
      const path = await deps.chooseExportPath(contentsId, `bookmarks_${isoDate(now())}.html`)
      if (path === undefined || path === null) return { outcome: 'cancelled', bookmarks: 0 }
      const roots = await deps.bookmarks.exportTree()
      await writeFileAtomic(path, writeNetscapeBookmarks(roots))
      const bookmarks = countTree(roots.bar) + countTree(roots.other)
      log.info('exported bookmarks', { bookmarks })
      return { outcome: 'exported', bookmarks }
    },

    async listChromeProfiles() {
      const dir = deps.chromeUserDataDir()
      return dir === null ? [] : listChromeProfiles(dir, log)
    },

    async importChrome(profile) {
      const dir = deps.chromeUserDataDir()
      // Only a profile Chrome has right now, by its folder name: never a path from the page.
      if (dir === null || !isChromeProfileId(profile)) return { outcome: 'not-found' }
      const known = await listChromeProfiles(dir, log)
      const match = known.find((candidate) => candidate.id === profile)
      if (match === undefined) return { outcome: 'not-found' }
      const bytes = await readChromeBookmarks(dir, profile)
      if (bytes === null) return { outcome: 'too-large' }
      const bounds = await limits()
      if (bounds === null) return { outcome: 'too-many' }
      let parsed: ParsedBookmarks
      try {
        parsed = parseChromeBookmarks(bytes.toString('utf8'), bounds)
      } catch (error) {
        if (!(error instanceof ChromeBookmarksFormatError)) throw error
        log.warn('Chrome bookmarks file not understood', { profile })
        return { outcome: 'invalid' }
      }
      return store(`Imported from Chrome (${isoDate(now())})`, parsed)
    },
  }
}
