import type { DatabaseSync } from 'node:sqlite'
import {
  BOOKMARK_ROOTS,
  MAX_BOOKMARK_DEPTH,
  MAX_BOOKMARK_NODES,
  type BookmarkKind,
  type BookmarkRoot,
} from '@shared/bookmarks'
import { settled, transaction } from './transaction'

/** A URL bookmark. */
export interface Bookmark {
  readonly id: number
  readonly url: string
  readonly title: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface BookmarkChanges {
  readonly url?: string
  readonly title?: string
}

/** A bookmark or folder in the tree (D-053). */
export interface BookmarkNode {
  readonly id: number
  /** Null for the two roots only. */
  readonly parentId: number | null
  readonly kind: BookmarkKind
  /** Which root this is; null for every other node. */
  readonly root: BookmarkRoot | null
  /** '' for folders. */
  readonly url: string
  readonly title: string
  /** Index among its parent's children. */
  readonly position: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** A node to insert with its subtree (imports). Titles and URLs are already validated. */
export type BookmarkTreeInput =
  | { readonly kind: 'url'; readonly title: string; readonly url: string }
  | { readonly kind: 'folder'; readonly title: string; readonly children: BookmarkTreeInput[] }

/** A folder of the bookmarks page's tree: whether it has subfolders of its own (D-076). */
export interface TreeFolder {
  readonly node: BookmarkNode
  readonly hasSubfolders: boolean
}

/**
 * A node appended by `appendNodes` (imports in batches, D-070): its parent is an existing
 * folder (`id`) or a folder earlier in the same batch (`index`). Titles and URLs are already
 * validated; `url` null is a folder.
 */
export interface AppendedNode {
  readonly parent: { readonly id: number } | { readonly index: number }
  readonly url: string | null
  readonly title: string
}

/** A node with its subtree, in position order (export). */
export type BookmarkTree =
  | (BookmarkNode & { readonly kind: 'url' })
  | (BookmarkNode & { readonly kind: 'folder'; readonly children: BookmarkTree[] })

/** Why a tree change was refused. */
export type BookmarkTreeErrorCode =
  'not-found' | 'not-a-folder' | 'root' | 'cycle' | 'too-deep' | 'too-many' | 'empty-name'

export class BookmarkTreeError extends Error {
  constructor(readonly code: BookmarkTreeErrorCode) {
    super(`bookmark tree change refused: ${code}`)
    this.name = 'BookmarkTreeError'
  }
}

/**
 * Bookmarks and folders (docs/architecture.md, "Bookmarks"). The tree has two fixed roots;
 * every other node is in a folder at a dense position (0, 1, 2, …). The repository keeps the
 * tree well-formed: no cycles, at most MAX_BOOKMARK_DEPTH levels below a root and at most
 * MAX_BOOKMARK_NODES nodes. Callers validate and normalise URLs (`bookmarkUrlOf`) and
 * titles.
 *
 * Promise-based although node:sqlite is synchronous (docs/architecture.md, "Storage").
 */
export interface BookmarkRepository {
  /** The ids of the two roots. */
  readonly roots: Readonly<Record<BookmarkRoot, number>>
  /** Every URL bookmark, most recently added first. */
  list(): Promise<Bookmark[]>
  /** A URL bookmark. */
  get(id: number): Promise<Bookmark | null>
  /** Any node, folders and roots included. */
  node(id: number): Promise<BookmarkNode | null>
  /**
   * A folder's children in order (empty for a missing folder or a URL bookmark), from
   * position `offset` on (positions are dense, so this seeks through the index).
   */
  children(parentId: number, limit?: number, offset?: number): Promise<BookmarkNode[]>
  /** How many children a folder has. */
  childCount(parentId: number): Promise<number>
  /** Every folder, roots included, ordered by parent and position. */
  folders(): Promise<BookmarkNode[]>
  /** The two roots, in order, as tree folders. */
  rootFolders(): Promise<TreeFolder[]>
  /**
   * Up to `limit` subfolders of `parentId` in order, after position `after` (-1, the default:
   * from the first). Folders' positions are not dense among folders alone, so pages continue
   * from the last position seen. Reads only the folder index (`bookmarks_folders`).
   */
  subfolders(parentId: number, limit: number, after?: number): Promise<TreeFolder[]>
  /** How many subfolders `parentId` has. */
  subfolderCount(parentId: number): Promise<number>
  /** The folders from a root down to `id` (inclusive); empty if `id` does not exist. */
  path(id: number): Promise<BookmarkNode[]>
  /** The oldest bookmark of `url`, if any. */
  findByUrl(url: string): Promise<Bookmark | null>
  /** Adds a bookmark to `parentId` at `index` (the end by default). */
  add(bookmark: {
    readonly url: string
    readonly title: string
    readonly parentId: number
    readonly index?: number
  }): Promise<Bookmark>
  /** Adds a folder to `parentId` at `index` (the end by default). */
  addFolder(folder: {
    readonly title: string
    readonly parentId: number
    readonly index?: number
  }): Promise<BookmarkNode>
  /** Resolves to the updated bookmark, or null if it does not exist. */
  update(id: number, changes: BookmarkChanges): Promise<Bookmark | null>
  /** Renames a folder (not a root); null if there is no such folder. */
  renameFolder(id: number, title: string): Promise<BookmarkNode | null>
  /**
   * Removes a node and, for a folder, everything in it. Resolves to the URLs of the removed
   * bookmarks (with duplicates), or null if nothing was removed. Roots cannot be removed.
   */
  remove(id: number): Promise<string[] | null>
  /** Moves a node into folder `parentId` at `index` (clamped). */
  move(id: number, parentId: number, index: number): Promise<BookmarkNode>
  /**
   * Adds a folder titled `title` at the end of `parentId` holding `tree`, in one
   * transaction. Throws BookmarkTreeError('too-many' or 'too-deep') if it does not fit.
   */
  insertTree(
    parentId: number,
    title: string,
    tree: readonly BookmarkTreeInput[],
  ): Promise<{ folder: BookmarkNode; bookmarks: number; folders: number }>
  /**
   * Appends `nodes` at the end of their folders, in one transaction, and resolves to their
   * ids in order. Throws BookmarkTreeError ('not-found', 'not-a-folder', 'too-deep' or
   * 'too-many') and adds nothing if one does not fit. Imports call it once per batch.
   */
  appendNodes(nodes: readonly AppendedNode[]): Promise<number[]>
  /** `id` and its subtree, or null if it does not exist. */
  subtree(id: number): Promise<BookmarkTree | null>
  /** How many bookmarks and folders there are (roots not counted). */
  count(): Promise<number>
  /** The URL of every bookmark (with duplicates). */
  urls(): Promise<string[]>
  /**
   * Bookmarks whose URL or title contains `term` (lowercased; ASCII case-insensitive), among
   * the BOOKMARK_SEARCH_WINDOW most recently added, newest first: address-bar suggestions.
   */
  search(term: string, limit: number): Promise<Bookmark[]>
}

/** How many of the newest bookmarks an address-bar lookup looks through (bounds the scan). */
export const BOOKMARK_SEARCH_WINDOW = 5_000

interface BookmarkRow {
  id: number
  parent_id: number | null
  url: string | null
  title: string
  position: number
  root: string | null
  created_at: number
  updated_at: number
}

const COLUMNS = 'id, parent_id, url, title, position, root, created_at, updated_at'

const isRoot = (value: string | null): value is BookmarkRoot =>
  value !== null && (BOOKMARK_ROOTS as readonly string[]).includes(value)

const toNode = (row: unknown): BookmarkNode | null => {
  if (row === undefined) return null
  const { id, parent_id, url, title, position, root, created_at, updated_at } = row as BookmarkRow
  return {
    id,
    parentId: parent_id,
    kind: url === null ? 'folder' : 'url',
    root: isRoot(root) ? root : null,
    url: url ?? '',
    title,
    position,
    createdAt: created_at,
    updatedAt: updated_at,
  }
}

const toBookmark = (row: unknown): Bookmark | null => {
  if (row === undefined) return null
  const { id, url, title, created_at, updated_at } = row as BookmarkRow
  if (url === null) return null
  return { id, url, title, createdAt: created_at, updatedAt: updated_at }
}

const treeFolders = (rows: unknown[]): TreeFolder[] =>
  rows.flatMap((row) => {
    const node = toNode(row)
    if (node === null) return []
    return [{ node, hasSubfolders: (row as { has_subfolders: number }).has_subfolders === 1 }]
  })

const nodes = (rows: unknown[]): BookmarkNode[] =>
  rows.flatMap((row) => {
    const node = toNode(row)
    return node === null ? [] : [node]
  })

export function createBookmarkRepository(
  db: DatabaseSync,
  now: () => number = Date.now,
): BookmarkRepository {
  const selectRoots = db.prepare('SELECT id, root FROM bookmarks WHERE root IS NOT NULL')
  const roots = Object.fromEntries(
    (selectRoots.all() as { id: number; root: string }[]).map(({ id, root }) => [root, id]),
  ) as Partial<Record<BookmarkRoot, number>>
  if (roots.bar === undefined || roots.other === undefined) {
    throw new Error('the bookmark roots are missing')
  }
  const rootIds: Readonly<Record<BookmarkRoot, number>> = Object.freeze({
    bar: roots.bar,
    other: roots.other,
  })

  const selectAll = db.prepare(
    `SELECT ${COLUMNS} FROM bookmarks WHERE url IS NOT NULL ORDER BY created_at DESC, id DESC`,
  )
  const selectNode = db.prepare(`SELECT ${COLUMNS} FROM bookmarks WHERE id = ?`)
  const selectByUrl = db.prepare(
    `SELECT ${COLUMNS} FROM bookmarks WHERE url = ? ORDER BY id LIMIT 1`,
  )
  const selectChildren = db.prepare(
    `SELECT ${COLUMNS} FROM bookmarks WHERE parent_id = ? AND position >= ?
     ORDER BY position, id LIMIT ?`,
  )
  const selectFolders = db.prepare(
    `SELECT ${COLUMNS} FROM bookmarks WHERE url IS NULL ORDER BY parent_id, position, id`,
  )
  const countChildren = db.prepare('SELECT count(*) AS n FROM bookmarks WHERE parent_id = ?')
  const HAS_SUBFOLDERS =
    'EXISTS (SELECT 1 FROM bookmarks AS c WHERE c.parent_id = b.id AND c.url IS NULL)'
  const B_COLUMNS = COLUMNS.split(', ')
    .map((column) => `b.${column}`)
    .join(', ')
  const selectRootFolders = db.prepare(
    `SELECT ${B_COLUMNS}, ${HAS_SUBFOLDERS} AS has_subfolders
     FROM bookmarks AS b WHERE b.root IS NOT NULL ORDER BY b.position, b.id`,
  )
  const selectSubfolders = db.prepare(
    `SELECT ${B_COLUMNS}, ${HAS_SUBFOLDERS} AS has_subfolders
     FROM bookmarks AS b WHERE b.parent_id = ? AND b.url IS NULL AND b.position > ?
     ORDER BY b.position LIMIT ?`,
  )
  const countSubfolders = db.prepare(
    'SELECT count(*) AS n FROM bookmarks WHERE parent_id = ? AND url IS NULL',
  )
  const countAll = db.prepare('SELECT count(*) AS n FROM bookmarks WHERE root IS NULL')
  const insert = db.prepare(
    `INSERT INTO bookmarks (parent_id, url, title, position, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING ${COLUMNS}`,
  )
  const updateRow = db.prepare(
    `UPDATE bookmarks SET url = ?, title = ?, updated_at = ? WHERE id = ? AND url IS NOT NULL
     RETURNING ${COLUMNS}`,
  )
  const renameRow = db.prepare(
    `UPDATE bookmarks SET title = ?, updated_at = ?
     WHERE id = ? AND url IS NULL AND root IS NULL RETURNING ${COLUMNS}`,
  )
  const shiftDown = db.prepare(
    'UPDATE bookmarks SET position = position - 1 WHERE parent_id = ? AND position > ?',
  )
  const shiftUp = db.prepare(
    'UPDATE bookmarks SET position = position + 1 WHERE parent_id = ? AND position >= ?',
  )
  const place = db.prepare(
    `UPDATE bookmarks SET parent_id = ?, position = ?, updated_at = ? WHERE id = ?
     RETURNING ${COLUMNS}`,
  )
  const park = db.prepare('UPDATE bookmarks SET position = -1 WHERE id = ?')
  const deleteRow = db.prepare('DELETE FROM bookmarks WHERE id = ? AND root IS NULL')
  const selectUrls = db.prepare('SELECT url FROM bookmarks WHERE url IS NOT NULL')
  const searchRecent = db.prepare(
    `SELECT ${COLUMNS} FROM (
       SELECT ${COLUMNS} FROM bookmarks WHERE url IS NOT NULL
       ORDER BY created_at DESC, id DESC LIMIT ?
     ) WHERE instr(lower(url), ?) > 0 OR instr(lower(title), ?) > 0 LIMIT ?`,
  )
  // A node's ancestors, nearest first. Bounded: the tree is at most MAX_BOOKMARK_DEPTH deep,
  // and the limit stops a (never expected) cycle in a damaged file.
  const selectAncestors = db.prepare(
    `WITH RECURSIVE up(id, parent_id, depth) AS (
       SELECT id, parent_id, 0 FROM bookmarks WHERE id = ?
       UNION ALL
       SELECT b.id, b.parent_id, up.depth + 1 FROM bookmarks AS b JOIN up ON b.id = up.parent_id
       WHERE up.depth < ${MAX_BOOKMARK_DEPTH + 2}
     )
     SELECT ${COLUMNS.split(', ')
       .map((column) => `b.${column}`)
       .join(', ')}, up.depth AS depth
     FROM up JOIN bookmarks AS b ON b.id = up.id ORDER BY up.depth`,
  )
  // A subtree, parents before children, each folder's children in order.
  const selectSubtree = db.prepare(
    `WITH RECURSIVE down(id, level) AS (
       SELECT id, 0 FROM bookmarks WHERE id = ?
       UNION ALL
       SELECT b.id, down.level + 1 FROM bookmarks AS b JOIN down ON b.parent_id = down.id
       WHERE down.level < ${MAX_BOOKMARK_DEPTH + 2}
     )
     SELECT ${COLUMNS.split(', ')
       .map((column) => `b.${column}`)
       .join(', ')}, down.level AS level
     FROM down JOIN bookmarks AS b ON b.id = down.id ORDER BY down.level, b.position, b.id`,
  )
  const selectSubtreeHeight = db.prepare(
    `WITH RECURSIVE down(id, level) AS (
       SELECT id, 1 FROM bookmarks WHERE id = ?
       UNION ALL
       SELECT b.id, down.level + 1 FROM bookmarks AS b JOIN down ON b.parent_id = down.id
       WHERE down.level <= ${MAX_BOOKMARK_DEPTH + 1}
     )
     SELECT max(level) AS height FROM down`,
  )

  const nodeOf = (id: number) => toNode(selectNode.get(id))
  const childCount = (parentId: number) => (countChildren.get(parentId) as { n: number }).n
  /** Rows from `id` up to its root, `id` first, each with its distance from `id`. */
  const ancestorsOf = (id: number) => nodes(selectAncestors.all(id))
  /** Levels below a root: a root is 0, its children 1. */
  const depthOf = (id: number) => ancestorsOf(id).length - 1
  /** Levels in `id`'s subtree, `id` included (a bookmark or an empty folder is 1). */
  const heightOf = (id: number) =>
    (selectSubtreeHeight.get(id) as { height: number | null }).height ?? 0
  const total = () => (countAll.get() as { n: number }).n

  /** The folder `parentId`, or a BookmarkTreeError. */
  const folderOf = (parentId: number): BookmarkNode => {
    const parent = nodeOf(parentId)
    if (parent === null) throw new BookmarkTreeError('not-found')
    if (parent.kind !== 'folder') throw new BookmarkTreeError('not-a-folder')
    return parent
  }

  /** Inserts at `index` (clamped; the end by default) of folder `parentId`. */
  const insertAt = (
    parentId: number,
    url: string | null,
    title: string,
    index: number | undefined,
  ): BookmarkNode => {
    folderOf(parentId)
    if (depthOf(parentId) + 1 > MAX_BOOKMARK_DEPTH) throw new BookmarkTreeError('too-deep')
    if (total() + 1 > MAX_BOOKMARK_NODES) throw new BookmarkTreeError('too-many')
    const count = childCount(parentId)
    const at = Math.min(Math.max(index ?? count, 0), count)
    shiftUp.run(parentId, at)
    const time = now()
    const added = toNode(insert.get(parentId, url, title, at, time, time))
    if (added === null) throw new Error('bookmark insert returned no row')
    return added
  }

  const buildTree = (rows: unknown[]): BookmarkTree | null => {
    const all = nodes(rows)
    const [top] = all
    if (top === undefined) return null
    const childrenOf = new Map<number, BookmarkTree[]>()
    const trees = all.map((node): BookmarkTree => {
      if (node.kind === 'url') return { ...node, kind: 'url' }
      const children: BookmarkTree[] = []
      childrenOf.set(node.id, children)
      return { ...node, kind: 'folder', children }
    })
    // Rows come level by level, each level in position order: appending keeps the order.
    for (const tree of trees.slice(1)) {
      if (tree.parentId !== null) childrenOf.get(tree.parentId)?.push(tree)
    }
    return trees[0] ?? null
  }

  return {
    roots: rootIds,

    list: () =>
      settled(() =>
        selectAll.all().flatMap((row) => {
          const bookmark = toBookmark(row)
          return bookmark === null ? [] : [bookmark]
        }),
      ),

    get: (id) => settled(() => toBookmark(selectNode.get(id))),

    node: (id) => settled(() => nodeOf(id)),

    children: (parentId, limit = MAX_BOOKMARK_NODES, offset = 0) =>
      settled(() => nodes(selectChildren.all(parentId, offset, limit))),

    childCount: (parentId) => settled(() => childCount(parentId)),

    folders: () => settled(() => nodes(selectFolders.all())),

    rootFolders: () => settled(() => treeFolders(selectRootFolders.all())),

    subfolders: (parentId, limit, after = -1) =>
      settled(() => treeFolders(selectSubfolders.all(parentId, after, limit))),

    subfolderCount: (parentId) => settled(() => (countSubfolders.get(parentId) as { n: number }).n),

    path: (id) =>
      settled(() =>
        ancestorsOf(id)
          .reverse()
          .filter((node) => node.kind === 'folder' || node.id === id),
      ),

    search: (term, limit) =>
      settled(() =>
        searchRecent.all(BOOKMARK_SEARCH_WINDOW, term, term, limit).flatMap((row) => {
          const bookmark = toBookmark(row)
          return bookmark === null ? [] : [bookmark]
        }),
      ),

    findByUrl: (url) => settled(() => toBookmark(selectByUrl.get(url))),

    add: ({ url, title, parentId, index }) =>
      settled(() => {
        const added = transaction(db, () => insertAt(parentId, url, title, index))
        return {
          id: added.id,
          url: added.url,
          title: added.title,
          createdAt: added.createdAt,
          updatedAt: added.updatedAt,
        }
      }),

    addFolder: ({ title, parentId, index }) =>
      settled(() => transaction(db, () => insertAt(parentId, null, title, index))),

    update: (id, changes) =>
      settled(() =>
        transaction(db, () => {
          const current = toBookmark(selectNode.get(id))
          if (current === null) return null
          return toBookmark(
            updateRow.get(changes.url ?? current.url, changes.title ?? current.title, now(), id),
          )
        }),
      ),

    renameFolder: (id, title) => settled(() => toNode(renameRow.get(title, now(), id))),

    remove: (id) =>
      settled(() =>
        transaction(db, () => {
          const node = nodeOf(id)
          if (node?.root !== null || node.parentId === null) return null
          const urls = nodes(selectSubtree.all(id)).flatMap((row) =>
            row.kind === 'url' ? [row.url] : [],
          )
          // ON DELETE CASCADE removes the subtree.
          if (Number(deleteRow.run(id).changes) === 0) return null
          shiftDown.run(node.parentId, node.position)
          return urls
        }),
      ),

    move: (id, parentId, index) =>
      settled(() =>
        transaction(db, () => {
          const node = nodeOf(id)
          if (node === null) throw new BookmarkTreeError('not-found')
          if (node.root !== null || node.parentId === null) throw new BookmarkTreeError('root')
          folderOf(parentId)
          // The new parent must not be the node or inside it.
          const above = ancestorsOf(parentId)
          if (above.some((ancestor) => ancestor.id === id)) throw new BookmarkTreeError('cycle')
          if (above.length - 1 + heightOf(id) > MAX_BOOKMARK_DEPTH) {
            throw new BookmarkTreeError('too-deep')
          }
          park.run(id)
          shiftDown.run(node.parentId, node.position)
          const count = childCount(parentId) - (node.parentId === parentId ? 1 : 0)
          const at = Math.min(Math.max(index, 0), count)
          shiftUp.run(parentId, at)
          const moved = toNode(place.get(parentId, at, now(), id))
          if (moved === null) throw new Error('bookmark move returned no row')
          return moved
        }),
      ),

    insertTree: (parentId, title, tree) =>
      settled(() =>
        transaction(db, () => {
          let bookmarks = 0
          let folders = 1
          let height = 1
          const measure = (items: readonly BookmarkTreeInput[], level: number) => {
            for (const item of items) {
              height = Math.max(height, level)
              if (item.kind === 'url') bookmarks += 1
              else {
                folders += 1
                measure(item.children, level + 1)
              }
            }
          }
          measure(tree, 2)
          folderOf(parentId)
          if (depthOf(parentId) + height > MAX_BOOKMARK_DEPTH) {
            throw new BookmarkTreeError('too-deep')
          }
          if (total() + bookmarks + folders > MAX_BOOKMARK_NODES) {
            throw new BookmarkTreeError('too-many')
          }
          const folder = insertAt(parentId, null, title, undefined)
          const time = now()
          const insertAll = (into: number, items: readonly BookmarkTreeInput[]) => {
            items.forEach((item, position) => {
              const row = toNode(
                insert.get(
                  into,
                  item.kind === 'url' ? item.url : null,
                  item.title,
                  position,
                  time,
                  time,
                ),
              )
              if (row === null) throw new Error('bookmark insert returned no row')
              if (item.kind === 'folder') insertAll(row.id, item.children)
            })
          }
          insertAll(folder.id, tree)
          return { folder, bookmarks, folders }
        }),
      ),

    appendNodes: (list) =>
      settled(() =>
        transaction(db, () => {
          if (total() + list.length > MAX_BOOKMARK_NODES) throw new BookmarkTreeError('too-many')
          // Each folder's depth and next free position, looked up once per batch.
          const folders = new Map<number, { depth: number; next: number }>()
          const placeIn = (parentId: number) => {
            let folder = folders.get(parentId)
            if (folder === undefined) {
              folderOf(parentId)
              folder = { depth: depthOf(parentId), next: childCount(parentId) }
              folders.set(parentId, folder)
            }
            if (folder.depth + 1 > MAX_BOOKMARK_DEPTH) throw new BookmarkTreeError('too-deep')
            folder.next += 1
            return { depth: folder.depth + 1, position: folder.next - 1 }
          }
          const time = now()
          const ids: number[] = []
          for (const node of list) {
            const parentId = 'id' in node.parent ? node.parent.id : ids[node.parent.index]
            if (parentId === undefined) throw new BookmarkTreeError('not-found')
            const { depth, position } = placeIn(parentId)
            const row = insert.get(parentId, node.url, node.title, position, time, time) as
              { id: number } | undefined
            if (row === undefined) throw new Error('bookmark insert returned no row')
            ids.push(row.id)
            if (node.url === null) folders.set(row.id, { depth, next: 0 })
          }
          return ids
        }),
      ),

    subtree: (id) => settled(() => buildTree(selectSubtree.all(id))),

    count: () => settled(total),

    urls: () => settled(() => (selectUrls.all() as { url: string }[]).map((row) => row.url)),
  }
}
