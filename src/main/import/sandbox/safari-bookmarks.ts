import {
  ImportTreeBuilder,
  type ImportLimits,
  type ParsedBookmarks,
} from '../../bookmarks/import-tree'
import { parseBplist, type PlistDict, type PlistValue } from './bplist'

/**
 * Safari's `~/Library/Safari/Bookmarks.plist` (a binary property list, D-072). The root
 * dictionary's `Children` holds Safari's special lists (the Favorites bar, the Bookmarks
 * Menu, the Reading List, and a History proxy) and anything the user put at the top level.
 * Folders are `WebBookmarkTypeList` (`Title`, `Children`); bookmarks are
 * `WebBookmarkTypeLeaf` (`URLString`, title in `URIDictionary.title`).
 */

/** Not Safari's bookmarks file (a valid plist of another shape). */
export class SafariBookmarksFormatError extends Error {
  constructor() {
    super('not a Safari bookmarks file')
    this.name = 'SafariBookmarksFormatError'
  }
}

/**
 * Safari's special lists and the folders they become. The Reading List is imported as a
 * folder of its own (D-072): its pages are ones the user chose to keep.
 */
const SPECIAL_LISTS: ReadonlyMap<string, string> = new Map([
  ['BookmarksBar', 'Favorites'],
  ['BookmarksMenu', 'Bookmarks Menu'],
  ['com.apple.ReadingList', 'Reading List'],
])

const isDict = (value: PlistValue | undefined): value is PlistDict =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === null

const string = (value: PlistValue | undefined): string => (typeof value === 'string' ? value : '')

const childrenOf = (node: PlistDict): readonly PlistValue[] => {
  const children = node.Children
  return Array.isArray(children) ? (children as readonly PlistValue[]) : []
}

/** Parses `Bookmarks.plist` into a bounded tree. Throws BplistError or SafariBookmarksFormatError. */
export function parseSafariBookmarks(bytes: Uint8Array, limits: ImportLimits): ParsedBookmarks {
  const root = parseBplist(bytes)
  if (!isDict(root) || !Array.isArray(root.Children)) throw new SafariBookmarksFormatError()
  const builder = new ImportTreeBuilder(limits)
  // The plist decoder returns one object per stored object, so a folder that the file
  // lists in many places is the same dictionary each time: it is walked once (D-071).
  const walked = new WeakSet<PlistDict>()

  const add = (into: ImportTreeBuilder['tree'], node: PlistValue, depth: number) => {
    if (!isDict(node)) {
      builder.visit()
      return
    }
    switch (node.WebBookmarkType) {
      case 'WebBookmarkTypeLeaf': {
        const uri = node.URIDictionary
        const title = isDict(uri) ? string(uri.title) : string(node.Title)
        builder.addUrl(into, string(node.URLString), title)
        break
      }
      case 'WebBookmarkTypeList': {
        if (walked.has(node)) {
          builder.visit()
          break
        }
        walked.add(node)
        const list = builder.addFolder(into, string(node.Title), depth)
        if (list !== null) walk(list, childrenOf(node), depth + 1)
        break
      }
      default:
        // Proxies (History) and unknown kinds are not bookmarks.
        builder.visit()
    }
  }

  const walk = (into: ImportTreeBuilder['tree'], nodes: readonly PlistValue[], depth: number) => {
    for (const node of nodes) {
      if (builder.done) {
        builder.markTruncated()
        return
      }
      add(into, node, depth)
    }
  }

  for (const node of root.Children as readonly PlistValue[]) {
    if (builder.done) {
      builder.markTruncated()
      break
    }
    if (!isDict(node)) {
      builder.visit()
      continue
    }
    const special = SPECIAL_LISTS.get(string(node.Title))
    if (node.WebBookmarkType === 'WebBookmarkTypeList' && special !== undefined) {
      const children = childrenOf(node)
      if (children.length === 0 || walked.has(node)) {
        builder.visit()
        continue
      }
      walked.add(node)
      const list = builder.addFolder(builder.tree, special, 1)
      if (list !== null) walk(list, children, 2)
    } else add(builder.tree, node, 1)
  }
  return builder.result()
}
