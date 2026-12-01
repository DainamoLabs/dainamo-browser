import { MAX_BOOKMARK_TITLE_LENGTH, type BookmarkRoot } from '@shared/bookmarks'
import { bookmarkUrlOf } from '@shared/url/web-page-url'
import { cleanText, prefix } from '../context-menu/menu-text'
import type { Logger } from '../logging'
import {
  BookmarkTreeError,
  type Bookmark,
  type BookmarkChanges,
  type BookmarkNode,
  type BookmarkRepository,
  type BookmarkTree,
  type BookmarkTreeInput,
  type TreeFolder,
} from '../storage/bookmark-repository'

export { MAX_BOOKMARK_TITLE_LENGTH }

/** A URL that cannot be bookmarked (only http(s) pages can be). */
export class InvalidBookmarkUrlError extends Error {
  constructor() {
    super('only web pages can be bookmarked')
    this.name = 'InvalidBookmarkUrlError'
  }
}

export class BookmarkNotFoundError extends Error {
  constructor(readonly id: number) {
    super(`no bookmark ${id}`)
    this.name = 'BookmarkNotFoundError'
  }
}

/** Where new bookmarks from the star go: the folder last chosen in its editor (D-054). */
export interface DefaultFolderStore {
  get(): number | null
  set(folderId: number): Promise<void>
}

/**
 * Bookmarks in effect (D-053). Every bookmarked URL is also kept in memory, so the address
 * bar's star (`TabState.isBookmarked`) is answered synchronously while tab snapshots are
 * built. Listeners hear about every change, so windows can republish their tabs and bars.
 */
export interface BookmarkService {
  readonly roots: Readonly<Record<BookmarkRoot, number>>
  isBookmarked(pageUrl: string): boolean
  list(): Promise<Bookmark[]>
  /** Bookmarks whose URL or title contains `term` (address-bar suggestions; bounded). */
  search(term: string, limit: number): Promise<Bookmark[]>
  node(id: number): Promise<BookmarkNode | null>
  /**
   * A folder's children in order, from position `offset` on; throws BookmarkNotFoundError
   * if it is not a folder.
   */
  children(folderId: number, limit?: number, offset?: number): Promise<BookmarkNode[]>
  /** How many children a folder has. */
  childCount(folderId: number): Promise<number>
  /** Every folder (roots first). */
  folders(): Promise<BookmarkNode[]>
  /** The two roots as tree folders (the bookmarks page's lazy tree, D-076). */
  rootFolders(): Promise<TreeFolder[]>
  /**
   * A page of a folder's subfolders after position `after`; throws BookmarkNotFoundError if
   * `folderId` is not a folder.
   */
  subfolders(folderId: number, limit: number, after?: number): Promise<TreeFolder[]>
  subfolderCount(folderId: number): Promise<number>
  /** The folders from a root down to `id`. */
  path(id: number): Promise<BookmarkNode[]>
  /** Where the star puts a new bookmark: the last folder chosen, else the bookmarks bar. */
  defaultFolder(): Promise<number>
  /**
   * The bookmark of `pageUrl`, created (titled `title`) in the default folder if the page has
   * none yet. Throws InvalidBookmarkUrlError for non-web URLs. Credentials are dropped.
   */
  bookmarkPage(pageUrl: string, title: string): Promise<{ bookmark: Bookmark; created: boolean }>
  /** Adds a bookmark to a folder (the bookmarks page). */
  addBookmark(parentId: number, url: string, title: string, index?: number): Promise<Bookmark>
  /**
   * Edits a bookmark's title or URL, or a folder's title (not a root's). Throws
   * BookmarkNotFoundError, or InvalidBookmarkUrlError for a non-web URL or a URL on a folder.
   */
  update(id: number, changes: BookmarkChanges): Promise<BookmarkNode>
  /** Removes a bookmark, or a folder with everything in it. Missing ids are a no-op. */
  remove(id: number): Promise<void>
  createFolder(parentId: number, title: string, index?: number): Promise<BookmarkNode>
  /**
   * Moves a node; throws BookmarkTreeError. `remember`: the user chose this folder for a new
   * bookmark (the star's editor), so the next one goes there too.
   */
  move(
    id: number,
    parentId: number,
    index: number,
    options?: { readonly remember?: boolean },
  ): Promise<BookmarkNode>
  /**
   * Adds an imported tree as a new folder at the end of the bookmarks bar. Every URL must
   * already be a normalised web URL (the parsers filter them); otherwise nothing is added and
   * InvalidBookmarkUrlError is thrown.
   */
  importTree(
    title: string,
    tree: readonly BookmarkTreeInput[],
  ): Promise<{ folder: BookmarkNode; bookmarks: number; folders: number }>
  /** Both roots with their subtrees (export). */
  exportTree(): Promise<{ bar: BookmarkTree; other: BookmarkTree }>
  /** How many bookmarks and folders there are (roots not counted). */
  count(): Promise<number>
  /** How many bookmarks a folder holds, at any depth, and its subfolders (delete prompts). */
  contentsOf(id: number): Promise<{ bookmarks: number; folders: number }>
  /** Normalised URLs of every bookmark (for keeping their favicons when history is cleared). */
  urls(): ReadonlySet<string>
  onChange(listener: () => void): () => void
  /**
   * `listener` hears the URLs that no bookmark has any more (removed or re-pointed), once
   * per change: deleting a folder releases all of its URLs in one call.
   */
  onUrlReleased(listener: (urls: readonly string[]) => void): () => void
}

/**
 * Cleans a title for storage (D-058): control (C0 and C1), bidi, zero-width and BOM
 * characters removed, whitespace runs collapsed to one space, trimmed, and at most
 * `MAX_BOOKMARK_TITLE_LENGTH` UTF-16 code units, never ending in half a surrogate pair.
 */
export function cleanBookmarkTitle(title: string): string {
  // Cleaning only drops characters, so looking at a bounded prefix is enough.
  const cleaned = cleanText(prefix(title, MAX_BOOKMARK_TITLE_LENGTH * 4))
  return prefix(cleaned, MAX_BOOKMARK_TITLE_LENGTH).trimEnd()
}

/** A folder name that is empty once cleaned. */
const folderName = (title: string): string => {
  const cleaned = cleanBookmarkTitle(title)
  if (cleaned === '') throw new BookmarkTreeError('empty-name')
  return cleaned
}

export async function createBookmarkService(
  repository: BookmarkRepository,
  log: Logger,
  defaultFolderStore?: DefaultFolderStore,
): Promise<BookmarkService> {
  /** Bookmarked URL → number of bookmarks with it. */
  const counts = new Map<string, number>()
  /** Adjusts `url`'s bookmark count; true when it drops to none. */
  const count = (url: string, delta: number): boolean => {
    const next = (counts.get(url) ?? 0) + delta
    if (next > 0) counts.set(url, next)
    else counts.delete(url)
    return next <= 0
  }
  for (const url of await repository.urls()) count(url, 1)

  const listeners = new Set<() => void>()
  const releaseListeners = new Set<(urls: readonly string[]) => void>()
  const notify = <T extends unknown[]>(targets: Set<(...args: T) => void>, ...args: T) => {
    for (const listener of targets) {
      try {
        listener(...args)
      } catch (error) {
        log.error('bookmark listener failed', { error })
      }
    }
  }
  const changed = (released: readonly string[] = []) => {
    notify(listeners)
    if (released.length > 0) notify(releaseListeners, released)
  }

  const normalise = (url: string): string => {
    const normalised = bookmarkUrlOf(url)
    if (normalised === null) throw new InvalidBookmarkUrlError()
    return normalised
  }

  const folderOrThrow = async (id: number): Promise<BookmarkNode> => {
    const node = await repository.node(id)
    if (node?.kind !== 'folder') throw new BookmarkNotFoundError(id)
    return node
  }

  const defaultFolder = async (): Promise<number> => {
    const chosen = defaultFolderStore?.get() ?? null
    if (chosen !== null) {
      const node = await repository.node(chosen)
      if (node?.kind === 'folder') return node.id
    }
    return repository.roots.bar
  }

  return {
    roots: repository.roots,

    isBookmarked(pageUrl) {
      const url = bookmarkUrlOf(pageUrl)
      return url !== null && counts.has(url)
    },

    list: () => repository.list(),

    search: (term, limit) => repository.search(term.toLowerCase(), limit),

    node: (id) => repository.node(id),

    async children(folderId, limit, offset) {
      await folderOrThrow(folderId)
      return repository.children(folderId, limit, offset)
    },

    async childCount(folderId) {
      await folderOrThrow(folderId)
      return repository.childCount(folderId)
    },

    folders: () => repository.folders(),

    rootFolders: () => repository.rootFolders(),

    async subfolders(folderId, limit, after) {
      await folderOrThrow(folderId)
      return repository.subfolders(folderId, limit, after)
    },

    async subfolderCount(folderId) {
      await folderOrThrow(folderId)
      return repository.subfolderCount(folderId)
    },

    path: (id) => repository.path(id),

    defaultFolder,

    async bookmarkPage(pageUrl, title) {
      const url = normalise(pageUrl)
      const existing = await repository.findByUrl(url)
      if (existing !== null) return { bookmark: existing, created: false }
      const bookmark = await repository.add({
        url,
        title: cleanBookmarkTitle(title),
        parentId: await defaultFolder(),
      })
      count(url, 1)
      changed()
      return { bookmark, created: true }
    },

    async addBookmark(parentId, rawUrl, title, index) {
      const url = normalise(rawUrl)
      await folderOrThrow(parentId)
      const bookmark = await repository.add({
        url,
        title: cleanBookmarkTitle(title),
        parentId,
        ...(index !== undefined && { index }),
      })
      count(url, 1)
      changed()
      return bookmark
    },

    async update(id, changes) {
      const before = await repository.node(id)
      if (before === null) throw new BookmarkNotFoundError(id)
      const title = changes.title === undefined ? undefined : cleanBookmarkTitle(changes.title)
      if (before.kind === 'folder') {
        if (changes.url !== undefined) throw new InvalidBookmarkUrlError()
        if (title === undefined) return before
        if (title === '') throw new BookmarkTreeError('empty-name')
        const renamed = await repository.renameFolder(id, title)
        if (renamed === null) throw new BookmarkNotFoundError(id)
        changed()
        return renamed
      }
      const url = changes.url === undefined ? undefined : normalise(changes.url)
      const updated = await repository.update(id, {
        ...(url !== undefined && { url }),
        ...(title !== undefined && { title }),
      })
      if (updated === null) throw new BookmarkNotFoundError(id)
      const released: string[] = []
      if (updated.url !== before.url) {
        count(updated.url, 1)
        if (count(before.url, -1)) released.push(before.url)
      }
      changed(released)
      const node = await repository.node(id)
      if (node === null) throw new BookmarkNotFoundError(id)
      return node
    },

    async remove(id) {
      const removed = await repository.remove(id)
      if (removed === null) return
      changed(removed.filter((url) => count(url, -1)))
    },

    async createFolder(parentId, title, index) {
      const folder = await repository.addFolder({
        parentId,
        title: folderName(title),
        ...(index !== undefined && { index }),
      })
      changed()
      return folder
    },

    async move(id, parentId, index, options = {}) {
      const moved = await repository.move(id, parentId, index)
      if (options.remember === true && defaultFolderStore !== undefined) {
        await defaultFolderStore.set(parentId).catch((error: unknown) => {
          log.error('could not remember the bookmark folder', { error })
        })
      }
      changed()
      return moved
    },

    async importTree(title, tree) {
      // Defence in depth: the parsers drop non-web URLs and clean titles, and nothing else
      // may get stored. Trees come from `ImportTreeBuilder`, whose depth is bounded (D-056).
      const checked = (items: readonly BookmarkTreeInput[]): BookmarkTreeInput[] =>
        items.map((item) => {
          if (item.kind === 'folder') {
            return {
              kind: 'folder',
              title: cleanBookmarkTitle(item.title),
              children: checked(item.children),
            }
          }
          if (bookmarkUrlOf(item.url) !== item.url) throw new InvalidBookmarkUrlError()
          return { kind: 'url', title: cleanBookmarkTitle(item.title), url: item.url }
        })
      const clean = checked(tree)
      const result = await repository.insertTree(repository.roots.bar, folderName(title), clean)
      const add = (items: readonly BookmarkTreeInput[]) => {
        for (const item of items) {
          if (item.kind === 'url') count(item.url, 1)
          else add(item.children)
        }
      }
      add(clean)
      changed()
      return result
    },

    async exportTree() {
      const [bar, other] = await Promise.all([
        repository.subtree(repository.roots.bar),
        repository.subtree(repository.roots.other),
      ])
      if (bar === null || other === null) throw new Error('the bookmark roots are missing')
      return { bar, other }
    },

    count: () => repository.count(),

    async contentsOf(id) {
      const tree = await repository.subtree(id)
      if (tree === null) throw new BookmarkNotFoundError(id)
      let bookmarks = 0
      let folders = 0
      const walk = (node: BookmarkTree) => {
        if (node.kind === 'url') {
          bookmarks += 1
          return
        }
        for (const child of node.children) {
          if (child.kind === 'folder') folders += 1
          walk(child)
        }
      }
      walk(tree)
      return { bookmarks, folders }
    },

    urls: () => new Set(counts.keys()),

    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    onUrlReleased(listener) {
      releaseListeners.add(listener)
      return () => {
        releaseListeners.delete(listener)
      }
    },
  }
}

export { BookmarkTreeError, type TreeFolder }
