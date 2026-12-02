import { randomBytes } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isoDate } from '@shared/import'
import type { BookmarkExportOutcome } from '@shared/ipc/contract'
import type { Logger } from '../logging'
import type { BookmarkService } from '../services/bookmarks'
import type { BookmarkTree } from '../storage/bookmark-repository'
import { writeNetscapeBookmarks } from './netscape-html'

export interface BookmarkTransferDeps {
  readonly bookmarks: Pick<BookmarkService, 'exportTree'>
  /**
   * A native save dialog opened by main for the window of the page with webContents
   * `contentsId`: the chosen path, null when cancelled, undefined without a window. A page
   * never names a path (docs/security.md).
   */
  readonly chooseExportPath: (
    contentsId: number,
    defaultName: string,
  ) => Promise<string | null | undefined>
  readonly now?: () => Date
  readonly log: Logger
}

/**
 * Bookmark export (D-056), for dainamo://bookmarks. Imports moved to Settings → Import, which
 * parses files in a separate process (src/main/import, D-069 to D-074).
 */
export interface BookmarkTransfer {
  exportHtml(contentsId: number): Promise<BookmarkExportOutcome>
}

/**
 * Writes `data` to `path` atomically: into a temporary file next to it, then renamed over
 * it, so a crash never leaves a half-written file where the user asked for one.
 */
export async function writeFileAtomic(path: string, data: string, mode = 0o644): Promise<void> {
  const temporary = join(
    dirname(path),
    `.${basename(path)}.${randomBytes(6).toString('hex')}.dainamo-tmp`,
  )
  try {
    await writeFile(temporary, data, { encoding: 'utf8', flag: 'wx', mode })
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

  return {
    async exportHtml(contentsId) {
      const path = await deps.chooseExportPath(contentsId, `bookmarks_${isoDate(now())}.html`)
      if (path === undefined || path === null) return { outcome: 'cancelled', bookmarks: 0 }
      const roots = await deps.bookmarks.exportTree()
      await writeFileAtomic(path, writeNetscapeBookmarks(roots))
      const bookmarks = countTree(roots.bar) + countTree(roots.other)
      log.info('exported bookmarks', { bookmarks })
      return { outcome: 'exported', bookmarks }
    },
  }
}
