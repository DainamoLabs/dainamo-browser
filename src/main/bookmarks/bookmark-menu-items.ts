import { MAX_MENU_DEPTH, MAX_MENU_ITEMS } from '@shared/bookmarks'
import { menuLabelText } from '../context-menu/menu-text'

/**
 * What the bookmarks bar's native menus contain (folders and the "»" overflow), built from
 * the tree within bounds so a folder of 50,000 imported bookmarks cannot build a giant menu.
 * Pure: Electron menus are made from these entries in bookmark-bar.ts. Labels come from
 * untrusted titles and URLs, so they go through the D1 menu-text sanitizer.
 */
export type BookmarkMenuEntry =
  | { readonly type: 'bookmark'; readonly id: number; readonly label: string }
  | {
      readonly type: 'folder'
      readonly id: number
      readonly label: string
      readonly children: readonly BookmarkMenuEntry[]
    }
  /** "Show All in Bookmarks": the rest of a folder, on dainamo://bookmarks. */
  | { readonly type: 'show-all'; readonly folderId: number }
  /** An empty folder's placeholder (disabled). */
  | { readonly type: 'empty' }

/** The part of a bookmark node a menu needs. */
export interface MenuNode {
  readonly id: number
  readonly kind: 'folder' | 'url'
  readonly title: string
  readonly url: string
}

/** Characters of a title shown in a menu. */
export const MENU_LABEL_LENGTH = 70

/** Most entries across one menu and all its submenus. */
export const MENU_BUDGET = 3_000

export interface BookmarkMenuOptions {
  readonly maxItems?: number
  readonly maxDepth?: number
  readonly budget?: number
}

/** A node's menu label: its title, or its URL when it has none. */
export function bookmarkMenuLabel(node: Pick<MenuNode, 'title' | 'url'>): string {
  const text = node.title.trim() === '' ? node.url : node.title
  const label = menuLabelText(text, MENU_LABEL_LENGTH)
  return label === '' ? '(untitled)' : label
}

/**
 * The menu for `nodes` (a folder's children, or the bar items that did not fit), loading
 * subfolders through `load(folderId, limit)`. `folderId` is where "Show All" leads.
 */
export async function buildBookmarkMenu(
  folderId: number,
  nodes: readonly MenuNode[],
  load: (folderId: number, limit: number) => Promise<readonly MenuNode[]>,
  options: BookmarkMenuOptions = {},
): Promise<BookmarkMenuEntry[]> {
  const maxItems = options.maxItems ?? MAX_MENU_ITEMS
  const maxDepth = options.maxDepth ?? MAX_MENU_DEPTH
  let budget = options.budget ?? MENU_BUDGET

  const build = async (
    id: number,
    items: readonly MenuNode[],
    depth: number,
  ): Promise<BookmarkMenuEntry[]> => {
    if (items.length === 0) return [{ type: 'empty' }]
    const entries: BookmarkMenuEntry[] = []
    for (const node of items.slice(0, maxItems)) {
      if (budget <= 0) break
      budget -= 1
      const label = bookmarkMenuLabel(node)
      if (node.kind === 'url') {
        entries.push({ type: 'bookmark', id: node.id, label })
        continue
      }
      const children =
        depth >= maxDepth || budget <= 0
          ? [{ type: 'show-all', folderId: node.id } as const]
          : await build(node.id, await load(node.id, maxItems + 1), depth + 1)
      entries.push({ type: 'folder', id: node.id, label, children })
    }
    if (entries.length < items.length) entries.push({ type: 'show-all', folderId: id })
    return entries
  }

  return build(folderId, nodes, 1)
}
