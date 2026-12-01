import type { BookmarkTreeInput } from '../storage/bookmark-repository'

/** An imported tree without the bookmarks Dainamo already has. */
export interface DeduplicatedTree {
  readonly tree: BookmarkTreeInput[]
  readonly bookmarks: number
  readonly folders: number
  readonly duplicates: number
}

/**
 * The duplicate rule for bookmark imports (D-070): a bookmark whose URL is already
 * bookmarked anywhere in Dainamo is skipped, as Chrome's importer does, so importing the
 * same browser again adds only what is new. URLs are compared normalised (`bookmarkUrlOf`,
 * fragment kept). Repeats inside one import are kept: the other browser had them in
 * several folders on purpose. A folder left empty only because its bookmarks were all
 * duplicates is dropped; a folder that was empty in the other browser is kept.
 */
export function withoutDuplicates(
  tree: readonly BookmarkTreeInput[],
  existing: ReadonlySet<string>,
): DeduplicatedTree {
  let bookmarks = 0
  let folders = 0
  let duplicates = 0
  // Recursive: imported trees are at most MAX_BOOKMARK_DEPTH deep (ImportTreeBuilder).
  const filter = (items: readonly BookmarkTreeInput[]): BookmarkTreeInput[] => {
    const kept: BookmarkTreeInput[] = []
    for (const item of items) {
      if (item.kind === 'url') {
        if (existing.has(item.url)) duplicates += 1
        else {
          kept.push(item)
          bookmarks += 1
        }
        continue
      }
      const children = filter(item.children)
      if (children.length === 0 && item.children.length > 0) continue
      kept.push({ kind: 'folder', title: item.title, children })
      folders += 1
    }
    return kept
  }
  const filtered = filter(tree)
  return { tree: filtered, bookmarks, folders, duplicates }
}
