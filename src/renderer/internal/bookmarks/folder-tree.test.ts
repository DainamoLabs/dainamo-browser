import { describe, expect, it } from 'vitest'
import type { BookmarkTreeFolder } from '@shared/ipc/contract'
import {
  ROOTS,
  rowWindow,
  scrollToShow,
  treeKeyAction,
  visibleRows,
  type Branch,
  type TreeRow,
} from './folder-tree'

const folder = (
  id: number,
  parentId: number | null,
  title: string,
  hasSubfolders = false,
): BookmarkTreeFolder => ({
  id,
  parentId,
  kind: 'folder',
  root: parentId === null ? (id === 1 ? 'bar' : 'other') : null,
  url: '',
  title,
  position: 0,
  createdAt: 0,
  updatedAt: 0,
  hasSubfolders,
})

const branch = (
  folders: BookmarkTreeFolder[],
  total = folders.length,
  next: number | null = null,
) => ({ folders, total, next }) satisfies Branch

// Bookmarks bar (1) > Work (3) > Old (5); Bookmarks bar > Home (4); Other bookmarks (2).
const branches = new Map<number, Branch>([
  [ROOTS, branch([folder(1, null, 'Bookmarks bar', true), folder(2, null, 'Other bookmarks')])],
  [1, branch([folder(3, 1, 'Work', true), folder(4, 1, 'Home')])],
  [3, branch([folder(5, 3, 'Old')])],
])

const describeRows = (rows: readonly TreeRow[]) =>
  rows.map((row) =>
    row.kind === 'folder'
      ? `${'  '.repeat(row.level - 1)}${row.folder.title}${row.expanded === null ? '' : row.expanded ? ' -' : ' +'} ${String(row.posinset)}/${String(row.setsize)}`
      : `${'  '.repeat(row.level - 1)}[${row.kind}]`,
  )

describe('visibleRows', () => {
  it('shows the roots and the loaded subfolders of expanded folders, depth first', () => {
    expect(describeRows(visibleRows(branches, new Set([1, 3])))).toEqual([
      'Bookmarks bar - 1/2',
      '  Work - 1/2',
      '    Old 1/1',
      '  Home 2/2',
      'Other bookmarks 2/2',
    ])
    expect(describeRows(visibleRows(branches, new Set([1])))).toEqual([
      'Bookmarks bar - 1/2',
      '  Work + 1/2',
      '  Home 2/2',
      'Other bookmarks 2/2',
    ])
    expect(describeRows(visibleRows(branches, new Set()))).toEqual([
      'Bookmarks bar + 1/2',
      'Other bookmarks 2/2',
    ])
  })

  it('marks an expanded folder that is still loading, and long branches with "more"', () => {
    const partial = new Map(branches)
    partial.delete(3)
    partial.set(1, branch([folder(3, 1, 'Work', true)], 1_200, 998))
    expect(describeRows(visibleRows(partial, new Set([1, 3])))).toEqual([
      'Bookmarks bar - 1/2',
      '  Work - 1/1200',
      '    [loading]',
      '  [more]',
      'Other bookmarks 2/2',
    ])
    const more = visibleRows(partial, new Set([1])).find((row) => row.kind === 'more')
    expect(more).toMatchObject({ parentId: 1, remaining: 1_199, level: 2 })
  })

  it('draws a folder once even if a damaged tree lists it twice', () => {
    const looped = new Map(branches)
    looped.set(5, branch([folder(3, 5, 'Work', true)]))
    const rows = visibleRows(looped, new Set([1, 3, 5]))
    expect(rows.filter((row) => row.kind === 'folder' && row.folder.id === 3)).toHaveLength(1)
  })
})

describe('treeKeyAction', () => {
  const rows = visibleRows(branches, new Set([1]))
  // Bookmarks bar, Work (closed), Home, Other bookmarks.
  const press = (key: string, index: number, modifiers: { alt?: boolean } = {}) =>
    treeKeyAction(
      { key, altKey: modifiers.alt === true, ctrlKey: false, metaKey: false },
      rows,
      index,
    )

  it('moves with Up, Down, Home and End, stopping at the ends', () => {
    expect(press('ArrowDown', 0)).toEqual({ kind: 'focus', index: 1 })
    expect(press('ArrowDown', 3)).toEqual({ kind: 'focus', index: 3 })
    expect(press('ArrowUp', 0)).toEqual({ kind: 'focus', index: 0 })
    expect(press('ArrowUp', 2)).toEqual({ kind: 'focus', index: 1 })
    expect(press('Home', 3)).toEqual({ kind: 'focus', index: 0 })
    expect(press('End', 0)).toEqual({ kind: 'focus', index: 3 })
  })

  it('expands, enters, collapses and goes to the parent with Right and Left', () => {
    expect(press('ArrowRight', 1)).toEqual({ kind: 'expand', id: 3 })
    expect(press('ArrowRight', 0)).toEqual({ kind: 'focus', index: 1 })
    // Nothing to expand.
    expect(press('ArrowRight', 2)).toBeNull()
    expect(press('ArrowLeft', 0)).toEqual({ kind: 'collapse', id: 1 })
    expect(press('ArrowLeft', 2)).toEqual({ kind: 'focus', index: 0 })
    expect(press('ArrowLeft', 3)).toBeNull()
  })

  it('selects with Enter and Space, loads more from a "more" row', () => {
    expect(press('Enter', 2)).toEqual({ kind: 'select', id: 4 })
    expect(press(' ', 0)).toEqual({ kind: 'select', id: 1 })
    const long = visibleRows(
      new Map([...branches, [1, branch([folder(3, 1, 'Work')], 900, 3)]]),
      new Set([1]),
    )
    const moreIndex = long.findIndex((row) => row.kind === 'more')
    expect(
      treeKeyAction(
        { key: 'Enter', altKey: false, ctrlKey: false, metaKey: false },
        long,
        moreIndex,
      ),
    ).toEqual({
      kind: 'load-more',
      parentId: 1,
    })
  })

  it('jumps to the next folder starting with a typed character, wrapping', () => {
    expect(press('h', 0)).toEqual({ kind: 'focus', index: 2 })
    expect(press('B', 2)).toEqual({ kind: 'focus', index: 0 })
    expect(press('o', 3)).toEqual({ kind: 'focus', index: 3 })
    expect(press('z', 0)).toBeNull()
    expect(press('F2', 0)).toBeNull()
    // Modified keys are not the tree's (Alt+Up/Down move rows elsewhere).
    expect(press('ArrowDown', 0, { alt: true })).toBeNull()
  })
})

describe('virtualization', () => {
  it('draws only the rows in view with some overscan', () => {
    expect(rowWindow(0, 300, 5_000, 30, 10)).toEqual({ start: 0, end: 21 })
    expect(rowWindow(3_000, 300, 5_000, 30, 10)).toEqual({ start: 90, end: 121 })
    expect(rowWindow(149_700, 300, 5_000, 30, 10)).toEqual({ start: 4_980, end: 5_000 })
    expect(rowWindow(0, 300, 3, 30)).toEqual({ start: 0, end: 3 })
  })

  it('scrolls just enough to show a focused row', () => {
    expect(scrollToShow(5, 0, 300, 30)).toBe(0)
    expect(scrollToShow(20, 0, 300, 30)).toBe(330)
    expect(scrollToShow(2, 300, 300, 30)).toBe(60)
  })
})
