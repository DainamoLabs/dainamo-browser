import { MAX_BOOKMARK_URL_LENGTH } from '@shared/bookmarks'
import { bookmarkUrlOf } from '@shared/url/web-page-url'
import { cleanBookmarkTitle } from '../services/bookmarks'
import type { BookmarkTreeInput } from '../storage/bookmark-repository'

/** What an import parser found: the tree to add, and what it left out. */
export interface ParsedBookmarks {
  readonly tree: BookmarkTreeInput[]
  readonly bookmarks: number
  readonly folders: number
  /** Bookmarks dropped: not http(s) (javascript:, data:, file:, place:, …) or unreadable. */
  readonly skipped: number
  /** Items past the item or depth limits were left out. */
  readonly truncated: boolean
}

export interface ImportLimits {
  /** Most bookmarks and folders kept. */
  readonly maxItems: number
  /** Deepest folder nesting kept, counted from the import's top level (1). */
  readonly maxDepth: number
}

/**
 * Collects an imported tree within limits. Parsers call it as they read; it validates every
 * URL (http(s) only, without credentials, bounded) and cleans every title, so a hostile file
 * can only ever produce ordinary bookmarks and folders.
 */
export class ImportTreeBuilder {
  readonly tree: BookmarkTreeInput[] = []
  private bookmarks = 0
  private folders = 0
  private skipped = 0
  private truncated = false

  constructor(private readonly limits: ImportLimits) {}

  private get full(): boolean {
    return this.bookmarks + this.folders >= this.limits.maxItems
  }

  /** Adds a bookmark to `into`; false if it was dropped. */
  addUrl(into: BookmarkTreeInput[] | null, rawUrl: string, rawTitle: string): boolean {
    if (into === null) {
      this.truncated = true
      return false
    }
    const url = rawUrl.length > MAX_BOOKMARK_URL_LENGTH ? null : bookmarkUrlOf(rawUrl.trim())
    if (url === null || url.length > MAX_BOOKMARK_URL_LENGTH) {
      this.skipped += 1
      return false
    }
    if (this.full) {
      this.truncated = true
      return false
    }
    into.push({ kind: 'url', title: cleanBookmarkTitle(rawTitle), url })
    this.bookmarks += 1
    return true
  }

  /**
   * Adds a folder to `into` at nesting `depth` (1 for the import's top level) and returns its
   * children list, or null when the folder is dropped (limits): its contents are dropped too.
   */
  addFolder(
    into: BookmarkTreeInput[] | null,
    rawTitle: string,
    depth: number,
  ): BookmarkTreeInput[] | null {
    if (into === null || depth > this.limits.maxDepth || this.full) {
      this.truncated = true
      return null
    }
    const children: BookmarkTreeInput[] = []
    into.push({ kind: 'folder', title: cleanBookmarkTitle(rawTitle), children })
    this.folders += 1
    return children
  }

  /** Something was left out for being past a limit. */
  markTruncated(): void {
    this.truncated = true
  }

  result(): ParsedBookmarks {
    return {
      tree: this.tree,
      bookmarks: this.bookmarks,
      folders: this.folders,
      skipped: this.skipped,
      truncated: this.truncated,
    }
  }
}
