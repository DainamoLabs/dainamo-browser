import { describe, expect, it } from 'vitest'
import { MAX_BOOKMARK_DEPTH, MAX_BOOKMARK_NODES } from '@shared/bookmarks'
import {
  BookmarkTreeError,
  createBookmarkRepository,
  type BookmarkRepository,
  type BookmarkTree,
  type BookmarkTreeInput,
} from './bookmark-repository'
import { openTestDatabase } from './testing'

const setup = () => {
  let time = 0
  const db = openTestDatabase()
  const bookmarks = createBookmarkRepository(db, () => (time += 1))
  return { db, bookmarks, bar: bookmarks.roots.bar, other: bookmarks.roots.other }
}

/** The titles of a folder's children, in order. */
const titles = async (bookmarks: BookmarkRepository, folder: number) =>
  (await bookmarks.children(folder)).map((node) => node.title)

/** Positions in a folder are 0, 1, 2, … */
const positions = async (bookmarks: BookmarkRepository, folder: number) =>
  (await bookmarks.children(folder)).map((node) => node.position)

const refusal = (code: string): unknown =>
  expect.objectContaining({ name: 'BookmarkTreeError', code })

describe('bookmark repository', () => {
  it('has the two roots, empty', async () => {
    const { bookmarks, bar, other } = setup()
    const folders = await bookmarks.folders()
    expect(
      folders.map(({ id, root, title, parentId, kind }) => ({ id, root, title, parentId, kind })),
    ).toEqual([
      { id: bar, root: 'bar', title: 'Bookmarks bar', parentId: null, kind: 'folder' },
      { id: other, root: 'other', title: 'Other bookmarks', parentId: null, kind: 'folder' },
    ])
    expect(await bookmarks.count()).toBe(0)
  })

  it('adds bookmarks at the end of a folder or at an index, and lists the newest first', async () => {
    const { db, bookmarks, bar } = setup()
    const a = await bookmarks.add({ url: 'https://a.example/', title: 'A', parentId: bar })
    const b = await bookmarks.add({ url: 'https://b.example/', title: 'B', parentId: bar })
    await bookmarks.add({ url: 'https://c.example/', title: 'C', parentId: bar, index: 1 })
    await bookmarks.add({ url: 'https://d.example/', title: 'D', parentId: bar, index: 99 })
    await bookmarks.add({ url: 'https://e.example/', title: 'E', parentId: bar, index: -5 })
    expect(a).toMatchObject({ url: 'https://a.example/', title: 'A', createdAt: 1, updatedAt: 1 })
    expect(await titles(bookmarks, bar)).toEqual(['E', 'A', 'C', 'B', 'D'])
    expect(await positions(bookmarks, bar)).toEqual([0, 1, 2, 3, 4])
    expect((await bookmarks.list()).map((bookmark) => bookmark.title)).toEqual([
      'E',
      'D',
      'C',
      'B',
      'A',
    ])
    expect(await bookmarks.get(b.id)).toEqual(b)
    expect(db.prepare('SELECT count(*) AS n FROM bookmarks WHERE parent_id IS NULL').get()).toEqual(
      { n: 2 },
    )
  })

  it('refuses to add into a bookmark or a missing folder', async () => {
    const { bookmarks, bar } = setup()
    const a = await bookmarks.add({ url: 'https://a.example/', title: 'A', parentId: bar })
    await expect(
      bookmarks.add({ url: 'https://b.example/', title: 'B', parentId: a.id }),
    ).rejects.toEqual(refusal('not-a-folder'))
    await expect(bookmarks.addFolder({ title: 'F', parentId: 999 })).rejects.toEqual(
      refusal('not-found'),
    )
  })

  it('searches URLs and titles case-insensitively, newest first, bounded', async () => {
    const { bookmarks, bar } = setup()
    await bookmarks.add({ url: 'https://docs.example/Rust', title: 'Docs', parentId: bar })
    await bookmarks.add({ url: 'https://b.example/', title: 'The RUST book', parentId: bar })
    await bookmarks.add({ url: 'https://c.example/', title: 'Other', parentId: bar })
    await bookmarks.addFolder({ title: 'rust folder', parentId: bar })
    const found = await bookmarks.search('rust', 10)
    expect(found.map((bookmark) => bookmark.title)).toEqual(['The RUST book', 'Docs'])
    expect(await bookmarks.search('rust', 1)).toHaveLength(1)
    expect(await bookmarks.search('nothing', 10)).toEqual([])
  })

  it('searches the newest bookmarks through the created_at index', () => {
    const { db } = setup()
    const plan = (
      db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT id FROM bookmarks WHERE url IS NOT NULL
           ORDER BY created_at DESC, id DESC LIMIT 5000`,
        )
        .all() as { detail: string }[]
    )
      .map((row) => row.detail)
      .join('\n')
    expect(plan).toContain('bookmarks_created_at')
  })

  it('reads folders through indexes', () => {
    const { db } = setup()
    const planOf = (sql: string) =>
      (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[])
        .map((row) => row.detail)
        .join('\n')
    expect(planOf('SELECT id FROM bookmarks WHERE parent_id = 1 ORDER BY position, id')).toMatch(
      /USING (COVERING )?INDEX bookmarks_(parent_position|folders)/,
    )
    expect(planOf('SELECT count(*) FROM bookmarks WHERE parent_id = 1')).toMatch(
      /USING (COVERING )?INDEX/,
    )
    // A later page seeks to its first position.
    expect(
      planOf(
        'SELECT id FROM bookmarks WHERE parent_id = 1 AND position >= 500 ORDER BY position, id',
      ),
    ).toMatch(/INDEX bookmarks_parent_position \(parent_id=\? AND position>\?\)/)
  })

  it('pages through a folder by position and counts its children', async () => {
    const { bookmarks } = setup()
    const { bar } = bookmarks.roots
    for (let index = 0; index < 7; index += 1) {
      await bookmarks.add({
        parentId: bar,
        url: `https://e.example/${String(index)}`,
        title: String(index),
      })
    }
    await expect(bookmarks.childCount(bar)).resolves.toBe(7)
    expect((await bookmarks.children(bar, 3, 0)).map((node) => node.title)).toEqual(['0', '1', '2'])
    expect((await bookmarks.children(bar, 3, 3)).map((node) => node.title)).toEqual(['3', '4', '5'])
    expect((await bookmarks.children(bar, 3, 6)).map((node) => node.title)).toEqual(['6'])
    await expect(bookmarks.children(bar, 3, 7)).resolves.toEqual([])
  })

  it('pages through subfolders after a position, with whether each has subfolders', async () => {
    const { bookmarks, bar, other } = setup()
    // Folders and bookmarks mixed: folder positions are not dense among folders alone.
    const ids: number[] = []
    for (let index = 0; index < 6; index += 1) {
      ids.push((await bookmarks.addFolder({ title: `F${String(index)}`, parentId: bar })).id)
      await bookmarks.add({ parentId: bar, url: `https://e.example/${String(index)}`, title: '' })
    }
    const [f0, , f2] = ids
    if (f0 === undefined || f2 === undefined) throw new Error('setup failed')
    await bookmarks.addFolder({ title: 'Inner', parentId: f2 })
    await bookmarks.add({ parentId: f0, url: 'https://e.example/inner', title: '' })

    const first = await bookmarks.subfolders(bar, 4)
    expect(first.map(({ node }) => node.title)).toEqual(['F0', 'F1', 'F2', 'F3'])
    // A bookmark inside does not count: only subfolders do.
    expect(first.map(({ hasSubfolders }) => hasSubfolders)).toEqual([false, false, true, false])
    const after = first.at(-1)?.node.position ?? -1
    expect((await bookmarks.subfolders(bar, 4, after)).map(({ node }) => node.title)).toEqual([
      'F4',
      'F5',
    ])
    await expect(bookmarks.subfolderCount(bar)).resolves.toBe(6)
    await expect(bookmarks.subfolderCount(other)).resolves.toBe(0)
    expect(
      (await bookmarks.rootFolders()).map(({ node, hasSubfolders }) => [node.root, hasSubfolders]),
    ).toEqual([
      ['bar', true],
      ['other', false],
    ])
  })

  it('reads subfolders through the folder index', () => {
    const { db } = setup()
    const planOf = (sql: string) =>
      (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[])
        .map((row) => row.detail)
        .join('\n')
    const page = planOf(
      `SELECT b.id, EXISTS (SELECT 1 FROM bookmarks AS c WHERE c.parent_id = b.id AND c.url IS NULL)
       FROM bookmarks AS b WHERE b.parent_id = 1 AND b.url IS NULL AND b.position > 10
       ORDER BY b.position LIMIT 501`,
    )
    expect(page).toMatch(/INDEX bookmarks_folders \(parent_id=\? AND position>\?\)/)
    expect(page).not.toMatch(/SCAN/)
    expect(page).not.toMatch(/TEMP B-TREE/)
    expect(planOf('SELECT count(*) FROM bookmarks WHERE parent_id = 1 AND url IS NULL')).toMatch(
      /INDEX bookmarks_folders \(parent_id=\?\)/,
    )
  })

  it('finds bookmarks by exact URL, oldest first', async () => {
    const { bookmarks, bar, other } = setup()
    const first = await bookmarks.add({ url: 'https://a.example/', title: 'First', parentId: bar })
    await bookmarks.add({ url: 'https://a.example/', title: 'Duplicate', parentId: other })
    expect(await bookmarks.findByUrl('https://a.example/')).toEqual(first)
    expect(await bookmarks.findByUrl('https://a.example/#x')).toBeNull()
    expect(await bookmarks.urls()).toEqual(['https://a.example/', 'https://a.example/'])
  })

  it('updates the title and URL, and reports unknown ids', async () => {
    const { bookmarks, bar } = setup()
    const added = await bookmarks.add({ url: 'https://a.example/', title: 'A', parentId: bar })
    expect(await bookmarks.update(added.id, { title: 'Renamed' })).toMatchObject({
      url: 'https://a.example/',
      title: 'Renamed',
      createdAt: 1,
      updatedAt: 2,
    })
    expect(await bookmarks.update(added.id, { url: 'https://b.example/' })).toMatchObject({
      url: 'https://b.example/',
      title: 'Renamed',
    })
    expect(await bookmarks.update(999, { title: 'x' })).toBeNull()
  })

  it('renames folders but never roots, and never edits a folder as a bookmark', async () => {
    const { bookmarks, bar } = setup()
    const folder = await bookmarks.addFolder({ title: 'F', parentId: bar })
    expect(await bookmarks.renameFolder(folder.id, 'G')).toMatchObject({ title: 'G' })
    expect(await bookmarks.renameFolder(bar, 'Mine')).toBeNull()
    expect(await bookmarks.update(folder.id, { title: 'x' })).toBeNull()
    expect(await bookmarks.get(folder.id)).toBeNull()
    expect((await bookmarks.node(bar))?.title).toBe('Bookmarks bar')
  })

  it('removes bookmarks, closing the gap', async () => {
    const { bookmarks, bar } = setup()
    const a = await bookmarks.add({ url: 'https://a.example/', title: 'A', parentId: bar })
    await bookmarks.add({ url: 'https://b.example/', title: 'B', parentId: bar })
    expect(await bookmarks.remove(a.id)).toEqual(['https://a.example/'])
    expect(await bookmarks.remove(a.id)).toBeNull()
    expect(await titles(bookmarks, bar)).toEqual(['B'])
    expect(await positions(bookmarks, bar)).toEqual([0])
  })

  it('removes a folder with its whole subtree and returns every URL in it', async () => {
    const { db, bookmarks, bar } = setup()
    const top = await bookmarks.addFolder({ title: 'Top', parentId: bar })
    const inner = await bookmarks.addFolder({ title: 'Inner', parentId: top.id })
    await bookmarks.add({ url: 'https://a.example/', title: 'A', parentId: top.id })
    await bookmarks.add({ url: 'https://b.example/', title: 'B', parentId: inner.id })
    await bookmarks.add({ url: 'https://c.example/', title: 'C', parentId: bar })
    expect((await bookmarks.remove(top.id))?.sort()).toEqual([
      'https://a.example/',
      'https://b.example/',
    ])
    expect(await titles(bookmarks, bar)).toEqual(['C'])
    expect(await positions(bookmarks, bar)).toEqual([0])
    // Nothing is left behind without a parent.
    expect(
      db
        .prepare(
          'SELECT count(*) AS n FROM bookmarks AS b WHERE root IS NULL AND NOT EXISTS (SELECT 1 FROM bookmarks AS p WHERE p.id = b.parent_id)',
        )
        .get(),
    ).toEqual({ n: 0 })
    expect(await bookmarks.count()).toBe(1)
  })

  it('never removes a root', async () => {
    const { bookmarks, bar, other } = setup()
    await bookmarks.add({ url: 'https://a.example/', title: 'A', parentId: bar })
    expect(await bookmarks.remove(bar)).toBeNull()
    expect(await bookmarks.remove(other)).toBeNull()
    expect(await titles(bookmarks, bar)).toEqual(['A'])
  })

  it('moves within a folder and between folders, keeping positions dense', async () => {
    const { bookmarks, bar, other } = setup()
    const [a, b, c] = await Promise.all(
      ['A', 'B', 'C'].map((title) =>
        bookmarks.add({ url: `https://${title}.example/`, title, parentId: bar }),
      ),
    )
    if (a === undefined || b === undefined || c === undefined) throw new Error('setup failed')
    await bookmarks.move(a.id, bar, 2)
    expect(await titles(bookmarks, bar)).toEqual(['B', 'C', 'A'])
    await bookmarks.move(a.id, bar, 0)
    expect(await titles(bookmarks, bar)).toEqual(['A', 'B', 'C'])
    await bookmarks.move(b.id, bar, 99)
    expect(await titles(bookmarks, bar)).toEqual(['A', 'C', 'B'])
    const moved = await bookmarks.move(c.id, other, 0)
    expect(moved).toMatchObject({ parentId: other, position: 0 })
    expect(await titles(bookmarks, bar)).toEqual(['A', 'B'])
    expect(await positions(bookmarks, bar)).toEqual([0, 1])
    expect(await titles(bookmarks, other)).toEqual(['C'])
  })

  it('refuses moves that would break the tree', async () => {
    const { bookmarks, bar, other } = setup()
    const outer = await bookmarks.addFolder({ title: 'Outer', parentId: bar })
    const inner = await bookmarks.addFolder({ title: 'Inner', parentId: outer.id })
    const a = await bookmarks.add({ url: 'https://a.example/', title: 'A', parentId: bar })
    await expect(bookmarks.move(outer.id, inner.id, 0)).rejects.toEqual(refusal('cycle'))
    await expect(bookmarks.move(outer.id, outer.id, 0)).rejects.toEqual(refusal('cycle'))
    await expect(bookmarks.move(bar, other, 0)).rejects.toEqual(refusal('root'))
    await expect(bookmarks.move(outer.id, a.id, 0)).rejects.toEqual(refusal('not-a-folder'))
    await expect(bookmarks.move(999, bar, 0)).rejects.toEqual(refusal('not-found'))
    // Nothing moved.
    expect(await titles(bookmarks, bar)).toEqual(['Outer', 'A'])
    expect(await titles(bookmarks, outer.id)).toEqual(['Inner'])
  })

  it(`bounds the depth to ${MAX_BOOKMARK_DEPTH} levels below a root`, async () => {
    const { bookmarks, bar } = setup()
    let parent = bar
    const chain: number[] = []
    for (let depth = 1; depth <= MAX_BOOKMARK_DEPTH; depth += 1) {
      parent = (await bookmarks.addFolder({ title: `L${depth}`, parentId: parent })).id
      chain.push(parent)
    }
    await expect(bookmarks.addFolder({ title: 'too deep', parentId: parent })).rejects.toEqual(
      refusal('too-deep'),
    )
    await expect(
      bookmarks.add({ url: 'https://a.example/', title: 'A', parentId: parent }),
    ).rejects.toEqual(refusal('too-deep'))
    // A two-level folder cannot go under level 19.
    const pair = await bookmarks.addFolder({ title: 'Pair', parentId: bar })
    await bookmarks.addFolder({ title: 'Child', parentId: pair.id })
    const level19 = chain[MAX_BOOKMARK_DEPTH - 2]
    const level18 = chain[MAX_BOOKMARK_DEPTH - 3]
    if (level19 === undefined || level18 === undefined) throw new Error('setup failed')
    await expect(bookmarks.move(pair.id, level19, 0)).rejects.toEqual(refusal('too-deep'))
    await expect(bookmarks.move(pair.id, level18, 0)).resolves.toMatchObject({
      parentId: level18,
    })
  })

  it('reports the path from a root down to a node', async () => {
    const { bookmarks, bar } = setup()
    const outer = await bookmarks.addFolder({ title: 'Outer', parentId: bar })
    const inner = await bookmarks.addFolder({ title: 'Inner', parentId: outer.id })
    expect((await bookmarks.path(inner.id)).map((node) => node.title)).toEqual([
      'Bookmarks bar',
      'Outer',
      'Inner',
    ])
    expect(await bookmarks.path(999)).toEqual([])
  })

  it('inserts an imported tree as one folder, in order, in one transaction', async () => {
    const { bookmarks, bar } = setup()
    await bookmarks.add({ url: 'https://first.example/', title: 'First', parentId: bar })
    const tree: BookmarkTreeInput[] = [
      { kind: 'url', title: 'A', url: 'https://a.example/' },
      {
        kind: 'folder',
        title: 'F',
        children: [
          { kind: 'url', title: 'B', url: 'https://b.example/' },
          { kind: 'folder', title: 'Empty', children: [] },
          { kind: 'url', title: 'C', url: 'https://c.example/' },
        ],
      },
    ]
    const result = await bookmarks.insertTree(bar, 'Imported', tree)
    expect(result).toMatchObject({ bookmarks: 3, folders: 3, folder: { title: 'Imported' } })
    expect(await titles(bookmarks, bar)).toEqual(['First', 'Imported'])
    const imported = await bookmarks.subtree(result.folder.id)
    const shape = (node: BookmarkTree | null): unknown =>
      node === null
        ? null
        : node.kind === 'url'
          ? node.title
          : { [node.title]: node.children.map(shape) }
    expect(shape(imported)).toEqual({ Imported: ['A', { F: ['B', { Empty: [] }, 'C'] }] })
  })

  it('refuses an import that does not fit, adding nothing', async () => {
    const { bookmarks, bar } = setup()
    let deep: BookmarkTreeInput = { kind: 'url', title: 'leaf', url: 'https://a.example/' }
    for (let level = 0; level < MAX_BOOKMARK_DEPTH; level += 1) {
      deep = { kind: 'folder', title: `L${level}`, children: [deep] }
    }
    await expect(bookmarks.insertTree(bar, 'Imported', [deep])).rejects.toBeInstanceOf(
      BookmarkTreeError,
    )
    const many: BookmarkTreeInput[] = Array.from({ length: MAX_BOOKMARK_NODES }, (_, index) => ({
      kind: 'url',
      title: String(index),
      url: `https://a.example/${index}`,
    }))
    await expect(bookmarks.insertTree(bar, 'Imported', many)).rejects.toEqual(refusal('too-many'))
    expect(await bookmarks.count()).toBe(0)
  })

  it('returns a subtree in order', async () => {
    const { bookmarks, bar, other } = setup()
    const f = await bookmarks.addFolder({ title: 'F', parentId: bar })
    await bookmarks.add({ url: 'https://b.example/', title: 'B', parentId: f.id })
    await bookmarks.add({ url: 'https://a.example/', title: 'A', parentId: f.id, index: 0 })
    await bookmarks.add({ url: 'https://c.example/', title: 'C', parentId: bar })
    const tree = await bookmarks.subtree(bar)
    expect(tree?.kind).toBe('folder')
    if (tree?.kind !== 'folder') return
    expect(tree.children.map((child) => child.title)).toEqual(['F', 'C'])
    const [folder] = tree.children
    expect(folder?.kind === 'folder' ? folder.children.map((child) => child.title) : null).toEqual([
      'A',
      'B',
    ])
    expect(await bookmarks.subtree(other)).toMatchObject({ kind: 'folder', children: [] })
    expect(await bookmarks.subtree(999)).toBeNull()
  })

  it('appends nodes under existing folders and folders of the same batch (D-070)', async () => {
    const { bookmarks, bar } = setup()
    await bookmarks.add({ url: 'https://first.example/', title: 'First', parentId: bar })
    const ids = await bookmarks.appendNodes([
      { parent: { id: bar }, url: null, title: 'F' },
      { parent: { index: 0 }, url: 'https://a.example/', title: 'A' },
      { parent: { index: 0 }, url: null, title: 'G' },
      { parent: { index: 2 }, url: 'https://b.example/', title: 'B' },
      { parent: { id: bar }, url: 'https://c.example/', title: 'C' },
    ])
    expect(ids).toHaveLength(5)
    expect(await titles(bookmarks, bar)).toEqual(['First', 'F', 'C'])
    expect(await positions(bookmarks, bar)).toEqual([0, 1, 2])
    const [f, , g] = ids
    expect(await titles(bookmarks, f ?? -1)).toEqual(['A', 'G'])
    // A later batch appends after what is there.
    await bookmarks.appendNodes([
      { parent: { id: g ?? -1 }, url: 'https://d.example/', title: 'D' },
    ])
    expect(await titles(bookmarks, g ?? -1)).toEqual(['B', 'D'])
    expect(await positions(bookmarks, g ?? -1)).toEqual([0, 1])
  })

  it('refuses a batch with a bad parent, too deep or too large, adding none of it', async () => {
    const { bookmarks, bar } = setup()
    const bookmark = await bookmarks.add({ url: 'https://a.example/', title: 'A', parentId: bar })
    const refused = [
      [[{ parent: { id: 999 }, url: null, title: 'X' }], 'not-found'],
      [[{ parent: { id: bookmark.id }, url: null, title: 'X' }], 'not-a-folder'],
      [
        [
          { parent: { id: bar }, url: null, title: 'X' },
          { parent: { index: 5 }, url: null, title: 'Y' },
        ],
        'not-found',
      ],
      [
        Array.from({ length: MAX_BOOKMARK_DEPTH + 1 }, (_, index) => ({
          parent: index === 0 ? { id: bar } : { index: index - 1 },
          url: null,
          title: String(index),
        })),
        'too-deep',
      ],
      [
        Array.from({ length: MAX_BOOKMARK_NODES }, () => ({
          parent: { id: bar },
          url: 'https://b.example/',
          title: '',
        })),
        'too-many',
      ],
    ] as const
    for (const [nodes, code] of refused) {
      await expect(bookmarks.appendNodes(nodes), code).rejects.toEqual(refusal(code))
    }
    await expect(bookmarks.count()).resolves.toBe(1)
  })
})
