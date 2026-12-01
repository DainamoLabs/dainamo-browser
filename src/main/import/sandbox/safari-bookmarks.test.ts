import { describe, expect, it } from 'vitest'
import { BplistError } from './bplist'
import {
  buildBplist,
  encodeBplist,
  safariFolder,
  safariLeaf,
  type RawPlistObject,
} from './bplist-testing'
import { parseSafariBookmarks, SafariBookmarksFormatError } from './safari-bookmarks'

const limits = { maxItems: 1000, maxDepth: 18 }

const file = (children: Parameters<typeof encodeBplist>[0][]) =>
  encodeBplist({ WebBookmarkFileVersion: 1, Children: children })

describe('parseSafariBookmarks (D-072)', () => {
  it('turns the Favorites bar, the menu and the Reading List into folders', () => {
    const parsed = parseSafariBookmarks(
      file([
        { WebBookmarkType: 'WebBookmarkTypeProxy', Title: 'History' },
        safariFolder('BookmarksBar', [
          safariLeaf('https://a.example/', 'A'),
          safariFolder('News', [safariLeaf('https://news.example/', 'News')]),
          safariLeaf('javascript:alert(1)', 'Bookmarklet'),
        ]),
        safariFolder('BookmarksMenu', []),
        safariFolder('com.apple.ReadingList', [
          {
            WebBookmarkType: 'WebBookmarkTypeLeaf',
            URLString: 'https://later.example/',
            URIDictionary: { title: 'Later' },
            ReadingList: { PreviewText: 'ignored' },
          },
        ]),
        safariFolder('Top folder', [safariLeaf('https://top.example/', '')]),
        safariLeaf('https://loose.example/', 'Loose'),
      ]),
      limits,
    )
    expect(parsed.tree).toEqual([
      {
        kind: 'folder',
        title: 'Favorites',
        children: [
          { kind: 'url', title: 'A', url: 'https://a.example/' },
          {
            kind: 'folder',
            title: 'News',
            children: [{ kind: 'url', title: 'News', url: 'https://news.example/' }],
          },
        ],
      },
      {
        kind: 'folder',
        title: 'Reading List',
        children: [{ kind: 'url', title: 'Later', url: 'https://later.example/' }],
      },
      {
        kind: 'folder',
        title: 'Top folder',
        children: [{ kind: 'url', title: '', url: 'https://top.example/' }],
      },
      { kind: 'url', title: 'Loose', url: 'https://loose.example/' },
    ])
    expect(parsed).toMatchObject({ bookmarks: 5, folders: 4, skipped: 1, truncated: false })
  })

  it('treats names like "constructor" as plain titles', () => {
    const parsed = parseSafariBookmarks(
      file([safariFolder('constructor', [safariLeaf('https://c.example/', '__proto__')])]),
      limits,
    )
    expect(parsed.tree).toEqual([
      {
        kind: 'folder',
        title: 'constructor',
        children: [{ kind: 'url', title: '__proto__', url: 'https://c.example/' }],
      },
    ])
  })

  it('refuses files of another shape', () => {
    expect(() => parseSafariBookmarks(encodeBplist(['not', 'a', 'dict']), limits)).toThrow(
      SafariBookmarksFormatError,
    )
    expect(() => parseSafariBookmarks(encodeBplist({ Children: 'x' }), limits)).toThrow(
      SafariBookmarksFormatError,
    )
    expect(() => parseSafariBookmarks(new TextEncoder().encode('{}'), limits)).toThrow(BplistError)
  })

  it('walks a folder that appears in many places once', () => {
    // One folder whose children list refers 1,000 times to itself-like folders: the
    // objects are shared, so the file is small but the tree it describes is huge.
    const objects: RawPlistObject[] = [
      { kind: 'dict', keys: [1, 2], values: [3, 4] },
      { kind: 'string', value: 'WebBookmarkFileVersion' },
      { kind: 'string', value: 'Children' },
      { kind: 'int', value: 1 },
      { kind: 'array', items: [5] },
      // 5: a folder whose children are 1,000 references to folder 6
      { kind: 'dict', keys: [7, 8, 9], values: [10, 11, 12] },
      { kind: 'dict', keys: [7, 8, 9], values: [10, 11, 13] },
      { kind: 'string', value: 'WebBookmarkType' },
      { kind: 'string', value: 'Title' },
      { kind: 'string', value: 'Children' },
      { kind: 'string', value: 'WebBookmarkTypeList' },
      { kind: 'string', value: 'Loop' },
      { kind: 'array', items: Array.from({ length: 1000 }, () => 6) },
      { kind: 'array', items: Array.from({ length: 1000 }, () => 14) },
      // 14: a bookmark
      { kind: 'dict', keys: [7, 15], values: [16, 17] },
      { kind: 'string', value: 'URLString' },
      { kind: 'string', value: 'WebBookmarkTypeLeaf' },
      { kind: 'string', value: 'https://loop.example/' },
    ]
    const started = performance.now()
    const parsed = parseSafariBookmarks(buildBplist(objects), { maxItems: 5000, maxDepth: 18 })
    expect(performance.now() - started).toBeLessThan(1000)
    // Folder 6 is one dictionary: walked once, its 1,000 bookmarks kept once.
    expect(parsed).toMatchObject({ folders: 2, bookmarks: 1000 })
  })

  it.each([
    ['one folder listed 100,001 times', 'same'],
    ['5,000 folders sharing one list', 'distinct'],
  ])('bounds the walk of %s whose children are all skipped', (_name, shape) => {
    // The reviewer's shape: the root lists folder(s) whose `Children` is one shared array
    // of 20,000 nulls. Walking every listing in full would take 100,001 × 20,000 steps.
    const folders = shape === 'same' ? 1 : 5_000
    const listings = shape === 'same' ? 100_001 : 5_000
    const objects: RawPlistObject[] = [
      { kind: 'dict', keys: [1], values: [2] },
      { kind: 'string', value: 'Children' },
      {
        kind: 'array',
        items: Array.from({ length: listings }, (_, index) => 9 + (index % folders)),
      },
      { kind: 'string', value: 'WebBookmarkType' },
      { kind: 'string', value: 'WebBookmarkTypeList' },
      { kind: 'string', value: 'Title' },
      { kind: 'string', value: 't' },
      { kind: 'array', items: Array.from({ length: 20_000 }, () => 8) },
      { kind: 'null' },
      ...Array.from({ length: folders }, () => ({
        kind: 'dict' as const,
        keys: [3, 5, 1],
        values: [4, 6, 7],
      })),
    ]
    const started = performance.now()
    const parsed = parseSafariBookmarks(buildBplist(objects), { maxItems: 100_000, maxDepth: 18 })
    expect(performance.now() - started).toBeLessThan(2000)
    expect(parsed.bookmarks).toBe(0)
    if (shape === 'distinct') expect(parsed.truncated).toBe(true)
  })
})
