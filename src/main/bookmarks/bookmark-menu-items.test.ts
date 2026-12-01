import { describe, expect, it, vi } from 'vitest'
import {
  bookmarkMenuLabel,
  buildBookmarkMenu,
  MENU_LABEL_LENGTH,
  type BookmarkMenuEntry,
  type MenuNode,
} from './bookmark-menu-items'

const url = (id: number, title = `B${id}`): MenuNode => ({
  id,
  kind: 'url',
  title,
  url: `https://${id}.example/`,
})
const folder = (id: number, title = `F${id}`): MenuNode => ({ id, kind: 'folder', title, url: '' })

describe('bookmarkMenuLabel', () => {
  it('uses the title, else the URL, sanitised and bounded', () => {
    expect(bookmarkMenuLabel({ title: 'Docs', url: 'https://a.example/' })).toBe('Docs')
    expect(bookmarkMenuLabel({ title: '  ', url: 'https://a.example/' })).toBe('https://a.example/')
    expect(bookmarkMenuLabel({ title: 'a‮b\nc&d', url: '' })).not.toMatch(/[‮\n]/)
    expect(bookmarkMenuLabel({ title: 'x'.repeat(500), url: '' }).length).toBeLessThanOrEqual(
      MENU_LABEL_LENGTH + 1,
    )
    expect(bookmarkMenuLabel({ title: '', url: '' })).toBe('(untitled)')
  })
})

describe('buildBookmarkMenu', () => {
  it('nests folders through the loader and marks empty folders', async () => {
    const tree = new Map<number, MenuNode[]>([
      [10, [url(11), folder(12)]],
      [12, []],
    ])
    const load = vi.fn((id: number) => Promise.resolve(tree.get(id) ?? []))
    await expect(buildBookmarkMenu(1, [url(2), folder(10)], load)).resolves.toEqual([
      { type: 'bookmark', id: 2, label: 'B2' },
      {
        type: 'folder',
        id: 10,
        label: 'F10',
        children: [
          { type: 'bookmark', id: 11, label: 'B11' },
          { type: 'folder', id: 12, label: 'F12', children: [{ type: 'empty' }] },
        ],
      },
    ])
  })

  it('cuts long folders, deep nesting and the total size, with "Show All"', async () => {
    const many = Array.from({ length: 10 }, (_, i) => url(100 + i))
    const entries = await buildBookmarkMenu(1, many, () => Promise.resolve([]), { maxItems: 4 })
    expect(entries).toHaveLength(5)
    expect(entries.at(-1)).toEqual({ type: 'show-all', folderId: 1 })

    // Every folder holds one folder: a chain far deeper than the menu goes.
    const load = vi.fn((id: number) => Promise.resolve([folder(id + 1)]))
    const deep = await buildBookmarkMenu(1, [folder(2)], load, { maxDepth: 3 })
    let level: readonly BookmarkMenuEntry[] = deep
    let depth = 0
    while (level[0]?.type === 'folder') {
      level = level[0].children
      depth += 1
    }
    expect(depth).toBe(3)
    expect(level).toEqual([{ type: 'show-all', folderId: 4 }])
    expect(load).toHaveBeenCalledTimes(2)

    const wide = vi.fn(() => Promise.resolve(Array.from({ length: 50 }, (_, i) => url(i + 1))))
    const budgeted = await buildBookmarkMenu(
      1,
      Array.from({ length: 50 }, (_, i) => folder(1000 + i)),
      wide,
      { budget: 120 },
    )
    const count = (items: readonly BookmarkMenuEntry[]): number =>
      items.reduce((sum, item) => sum + 1 + (item.type === 'folder' ? count(item.children) : 0), 0)
    expect(count(budgeted)).toBeLessThan(200)
    expect(budgeted.at(-1)).toEqual({ type: 'show-all', folderId: 1 })
  })
})
