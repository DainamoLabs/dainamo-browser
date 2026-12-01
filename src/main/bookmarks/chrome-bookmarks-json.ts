import { ImportTreeBuilder, type ImportLimits, type ParsedBookmarks } from './import-tree'

/**
 * Parsing Chrome's `Bookmarks` JSON (D-057). Kept apart from the profile listing, which
 * needs the file system: this runs in the import sandbox (D-087) and uses no Node API.
 */

/** Chrome's root folders, in its order, with the names Dainamo gives them. */
const CHROME_ROOTS = [
  ['bookmark_bar', 'Bookmarks bar'],
  ['other', 'Other bookmarks'],
  ['synced', 'Mobile bookmarks'],
] as const

/** Not valid Chrome bookmarks JSON. */
export class ChromeBookmarksFormatError extends Error {
  constructor() {
    super('not a Chrome bookmarks file')
    this.name = 'ChromeBookmarksFormatError'
  }
}

/**
 * Parses Chrome's `Bookmarks` JSON into a bounded tree: one folder per non-empty Chrome root
 * (bookmarks bar, other, mobile). Only http(s) bookmarks are kept.
 */
export function parseChromeBookmarks(json: string, limits: ImportLimits): ParsedBookmarks {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new ChromeBookmarksFormatError()
  }
  const roots = (parsed as { roots?: unknown } | null)?.roots
  if (typeof roots !== 'object' || roots === null) throw new ChromeBookmarksFormatError()
  const builder = new ImportTreeBuilder(limits)

  const walk = (into: ImportTreeBuilder['tree'] | null, nodes: unknown, depth: number) => {
    if (!Array.isArray(nodes)) return
    for (const node of nodes as unknown[]) {
      if (typeof node !== 'object' || node === null) continue
      const { type, name, url, children } = node as Record<string, unknown>
      const title = typeof name === 'string' ? name : ''
      if (type === 'url' && typeof url === 'string') builder.addUrl(into, url, title)
      else if (type === 'folder') {
        const list = builder.addFolder(into, title, depth)
        // A dropped folder's contents are not walked at all (depth bound).
        if (list !== null) walk(list, children, depth + 1)
      }
    }
  }

  for (const [key, title] of CHROME_ROOTS) {
    const root = (roots as Record<string, unknown>)[key]
    const children = (root as { children?: unknown } | null)?.children
    if (!Array.isArray(children) || children.length === 0) continue
    const list = builder.addFolder(builder.tree, title, 1)
    if (list !== null) walk(list, children, 2)
  }
  return builder.result()
}
