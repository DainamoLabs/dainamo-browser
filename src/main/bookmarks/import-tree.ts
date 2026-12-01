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
  /** Items looked at, kept or not: bounds the walk of a file that repeats itself (D-071). */
  private looked = 0

  constructor(private readonly limits: ImportLimits) {}

  private get full(): boolean {
    return this.bookmarks + this.folders >= this.limits.maxItems
  }

  /**
   * Nothing more can be added: the item limit is reached, or the parser looked at four
   * times as many items as it may keep (a plist that refers to one folder from many places
   * would otherwise be walked again and again). Parsers stop walking once this is true.
   */
  get done(): boolean {
    return this.full || this.looked > this.limits.maxItems * 4
  }

  private look(): boolean {
    this.looked += 1
    if (this.done) {
      this.truncated = true
      return false
    }
    return true
  }

  /**
   * Counts an entry the parser looked at without adding it (a non-dictionary, a proxy, an
   * unknown kind, a folder seen before). False once the walk must stop: every entry visited
   * counts against the budget, so a file whose entries are mostly skipped still ends
   * quickly (D-071).
   */
  visit(): boolean {
    return this.look()
  }

  /** Adds a bookmark to `into`; false if it was dropped. */
  addUrl(into: BookmarkTreeInput[] | null, rawUrl: string, rawTitle: string): boolean {
    if (!this.look()) return false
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
    if (!this.look()) return null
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
