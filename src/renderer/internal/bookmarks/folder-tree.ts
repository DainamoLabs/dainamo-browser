import type { BookmarkTreeFolder } from '@shared/ipc/contract'

/**
 * The bookmarks page's lazy folder tree (D-076), DOM-free so it can be unit tested: which rows
 * are visible, which keys do what (the ARIA tree pattern) and which rows are drawn
 * (virtualized: only the rows in view).
 */

/** The loaded subfolders of one folder (or of the roots: key `ROOTS`). */
export interface Branch {
  readonly folders: readonly BookmarkTreeFolder[]
  /** How many subfolders there are in all. */
  readonly total: number
  /** Where the next page starts (`after`), null when everything is loaded. */
  readonly next: number | null
}

/** The key of the roots' branch. */
export const ROOTS = 0

export type Branches = ReadonlyMap<number, Branch>

/** One row of the tree as drawn. */
export type TreeRow =
  | {
      readonly kind: 'folder'
      readonly key: string
      readonly folder: BookmarkTreeFolder
      /** 1 for the roots. */
      readonly level: number
      /** 1-based position among its loaded siblings, and how many siblings there are. */
      readonly posinset: number
      readonly setsize: number
      /** Null when it has no subfolders (nothing to expand). */
      readonly expanded: boolean | null
    }
  | {
      /** "Show more folders": the rest of a long branch, a page at a time. */
      readonly kind: 'more'
      readonly key: string
      readonly parentId: number
      readonly level: number
      readonly remaining: number
    }
  | {
      /** An expanded folder whose subfolders are still loading. */
      readonly kind: 'loading'
      readonly key: string
      readonly parentId: number
      readonly level: number
    }

/** The visible rows: the roots, and the loaded subfolders of every expanded folder. */
export function visibleRows(branches: Branches, expanded: ReadonlySet<number>): TreeRow[] {
  const rows: TreeRow[] = []
  // Iterative: a deep tree (20 levels) is fine either way, but a damaged one must not loop.
  const seen = new Set<number>()
  const visit = (parentKey: number, level: number) => {
    const stack: { readonly parentKey: number; readonly level: number; index: number }[] = [
      { parentKey, level, index: 0 },
    ]
    while (stack.length > 0) {
      const frame = stack.at(-1)
      if (frame === undefined) break
      const branch = branches.get(frame.parentKey)
      if (branch === undefined) {
        stack.pop()
        continue
      }
      const folder = branch.folders[frame.index]
      if (folder === undefined) {
        stack.pop()
        if (branch.next !== null && frame.parentKey !== ROOTS) {
          rows.push({
            kind: 'more',
            key: `more:${String(frame.parentKey)}`,
            parentId: frame.parentKey,
            level: frame.level,
            remaining: Math.max(0, branch.total - branch.folders.length),
          })
        }
        continue
      }
      frame.index += 1
      if (seen.has(folder.id)) continue
      seen.add(folder.id)
      const open = folder.hasSubfolders && expanded.has(folder.id)
      rows.push({
        kind: 'folder',
        key: `folder:${String(folder.id)}`,
        folder,
        level: frame.level,
        posinset: frame.index,
        setsize: Math.max(branch.total, branch.folders.length),
        expanded: folder.hasSubfolders ? open : null,
      })
      if (!open) continue
      if (branches.has(folder.id)) {
        stack.push({ parentKey: folder.id, level: frame.level + 1, index: 0 })
      } else {
        rows.push({
          kind: 'loading',
          key: `loading:${String(folder.id)}`,
          parentId: folder.id,
          level: frame.level + 1,
        })
      }
    }
  }
  visit(ROOTS, 1)
  return rows
}

/** What a key pressed in the tree does. */
export type TreeKeyAction =
  | { readonly kind: 'focus'; readonly index: number }
  | { readonly kind: 'expand'; readonly id: number }
  | { readonly kind: 'collapse'; readonly id: number }
  /** Show the folder's contents (Enter, Space). */
  | { readonly kind: 'select'; readonly id: number }
  | { readonly kind: 'load-more'; readonly parentId: number }
  | null

/**
 * The ARIA tree pattern: Up/Down move, Home/End go to the ends, Right expands a closed folder
 * or moves into an open one, Left collapses an open folder or moves to the parent, Enter and
 * Space select (or load more), and a printable character moves to the next folder whose name
 * starts with it (type-ahead).
 */
export function treeKeyAction(
  event: {
    readonly key: string
    readonly altKey: boolean
    readonly ctrlKey: boolean
    readonly metaKey: boolean
  },
  rows: readonly TreeRow[],
  index: number,
): TreeKeyAction {
  const row = rows[index]
  if (row === undefined || event.altKey || event.ctrlKey || event.metaKey) return null
  const last = rows.length - 1
  switch (event.key) {
    case 'ArrowDown':
      return { kind: 'focus', index: Math.min(index + 1, last) }
    case 'ArrowUp':
      return { kind: 'focus', index: Math.max(index - 1, 0) }
    case 'Home':
      return { kind: 'focus', index: 0 }
    case 'End':
      return { kind: 'focus', index: last }
    case 'ArrowRight':
      if (row.kind !== 'folder' || row.expanded === null) return null
      if (!row.expanded) return { kind: 'expand', id: row.folder.id }
      return (rows[index + 1]?.level ?? 0) > row.level ? { kind: 'focus', index: index + 1 } : null
    case 'ArrowLeft': {
      if (row.kind === 'folder' && row.expanded === true) {
        return { kind: 'collapse', id: row.folder.id }
      }
      for (let at = index - 1; at >= 0; at -= 1) {
        if ((rows[at]?.level ?? 0) < row.level) return { kind: 'focus', index: at }
      }
      return null
    }
    case 'Enter':
    case ' ':
      if (row.kind === 'folder') return { kind: 'select', id: row.folder.id }
      if (row.kind === 'more') return { kind: 'load-more', parentId: row.parentId }
      return null
    default:
      return typeAhead(event.key, rows, index)
  }
}

/** The next folder after `index` (wrapping) whose title starts with the typed character. */
function typeAhead(key: string, rows: readonly TreeRow[], index: number): TreeKeyAction {
  // One typed character (a key such as `F2` or `Tab` is longer).
  if (key.length !== 1 || key.trim() === '') return null
  const wanted = key.toLocaleLowerCase()
  for (let step = 1; step <= rows.length; step += 1) {
    const at = (index + step) % rows.length
    const row = rows[at]
    if (row?.kind === 'folder' && row.folder.title.toLocaleLowerCase().startsWith(wanted)) {
      return { kind: 'focus', index: at }
    }
  }
  return null
}

/**
 * The rows to draw for a viewport (virtualization): from `start` (inclusive) to `end`
 * (exclusive), with `overscan` extra rows on each side.
 */
export function rowWindow(
  scrollTop: number,
  viewportHeight: number,
  rowCount: number,
  rowHeight: number,
  overscan = 10,
): { readonly start: number; readonly end: number } {
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight)
  const visible = Math.ceil(Math.max(0, viewportHeight) / rowHeight) + 1
  return {
    start: Math.max(0, Math.min(first - overscan, rowCount)),
    end: Math.min(rowCount, first + visible + overscan),
  }
}

/** The scroll position that shows row `index` (unchanged if it is already in view). */
export function scrollToShow(
  index: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
): number {
  const top = index * rowHeight
  if (top < scrollTop) return top
  if (top + rowHeight > scrollTop + viewportHeight) return top + rowHeight - viewportHeight
  return scrollTop
}
