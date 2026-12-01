/**
 * Bookmark tree rules shared by the main process and the pages (D-053). Bookmarks form a
 * tree of folders and URL bookmarks under two fixed roots, as in Chrome: the bookmarks bar
 * and "Other bookmarks". Main enforces every bound here; pages use them to explain limits.
 */

/** The fixed root folders. They cannot be renamed, moved or deleted. */
export const BOOKMARK_ROOTS = ['bar', 'other'] as const
export type BookmarkRoot = (typeof BOOKMARK_ROOTS)[number]

export const BOOKMARK_ROOT_TITLES: Readonly<Record<BookmarkRoot, string>> = {
  bar: 'Bookmarks bar',
  other: 'Other bookmarks',
}

/** Deepest nesting below a root: a root's children are at depth 1. */
export const MAX_BOOKMARK_DEPTH = 20

/** Most bookmarks and folders a profile holds (roots not counted). */
export const MAX_BOOKMARK_NODES = 100_000

/** Longest stored title; longer ones are cut. */
export const MAX_BOOKMARK_TITLE_LENGTH = 1024

/** Longest bookmark URL. */
export const MAX_BOOKMARK_URL_LENGTH = 8192

/** Most children of a folder one `bookmarks:list-folder` call returns (a page of rows). */
export const BOOKMARK_LIST_PAGE = 500

/** Items of the bar root the browser UI receives (the rest are reached through "»"). */
export const MAX_BAR_ITEMS = 100

/** Most entries one native folder menu lists before "Show all in Bookmarks". */
export const MAX_MENU_ITEMS = 500

/** How deep native folder menus nest before "Show all in Bookmarks". */
export const MAX_MENU_DEPTH = 8

/**
 * A bookmark drag's token (D-084): the random per-drag `DataTransfer` type of a bookmark or
 * folder dragged from the bookmarks bar or the bookmarks page carries it, and main maps it to
 * the bookmark while the drag lasts, so a drop in another window or on the other surface moves
 * the bookmark. A lowercase version 4 UUID (`crypto.randomUUID()`).
 */
export const BOOKMARK_DRAG_TOKEN_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export type BookmarkKind = 'folder' | 'url'

/** The part of a folder `folderOutline` needs. */
export interface OutlineFolder {
  readonly id: number
  readonly parentId: number | null
  readonly position: number
}

/**
 * Folders in outline order (each folder followed by its subfolders, by position) with their
 * depth (roots are 0): the bookmarks page's tree and the folder pickers. Folders whose
 * parent is not in the list are left out; iterative, so a deep tree cannot overflow the stack.
 */
export function folderOutline<T extends OutlineFolder>(
  folders: readonly T[],
): { readonly folder: T; readonly depth: number }[] {
  const children = new Map<number | null, T[]>()
  for (const folder of folders) {
    const siblings = children.get(folder.parentId) ?? []
    siblings.push(folder)
    children.set(folder.parentId, siblings)
  }
  for (const siblings of children.values()) siblings.sort((a, b) => a.position - b.position)
  const result: { folder: T; depth: number }[] = []
  const stack = [...(children.get(null) ?? [])].reverse().map((folder) => ({ folder, depth: 0 }))
  const seen = new Set<number>()
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (seen.has(next.folder.id)) continue
    seen.add(next.folder.id)
    result.push(next)
    const below = children.get(next.folder.id) ?? []
    for (let i = below.length - 1; i >= 0; i -= 1) {
      const folder = below[i]
      if (folder !== undefined) stack.push({ folder, depth: next.depth + 1 })
    }
  }
  return result
}

/** Most subfolders one `bookmarks:list-subfolders` call returns (the page's lazy tree). */
export const FOLDER_TREE_PAGE = 500

/**
 * Where a node dropped into the slot `slot` of folder `parentId` ends up (D-075). A drop names
 * the gap it was dropped in, counted among the folder's children *before* the move (0: before
 * the first child). Main's move takes the index the node has *after* leaving its old place, so
 * a node moved down within its own folder lands one lower. `slot` may be past the end (the end).
 */
export function indexForSlot(
  node: { readonly parentId: number | null; readonly position: number },
  parentId: number,
  slot: number,
): number {
  const at = Math.max(0, slot)
  return node.parentId === parentId && node.position < at ? at - 1 : at
}
