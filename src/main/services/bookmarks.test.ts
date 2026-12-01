import { describe, expect, it, vi } from 'vitest'
import { MAX_BOOKMARK_NODES } from '@shared/bookmarks'
import { createBookmarkRepository } from '../storage/bookmark-repository'
import { openTestDatabase, testLogger } from '../storage/testing'
import {
  BookmarkNotFoundError,
  createBookmarkService,
  cleanBookmarkTitle,
  InvalidBookmarkUrlError,
  MAX_BOOKMARK_TITLE_LENGTH,
} from './bookmarks'

const setup = async () => {
  const db = openTestDatabase()
  const repository = createBookmarkRepository(db)
  const service = await createBookmarkService(repository, testLogger())
  return { db, repository, service }
}

describe('bookmark service', () => {
  it('bookmarks a page once, without credentials, and answers the star synchronously', async () => {
    const { service } = await setup()
    const listener = vi.fn()
    service.onChange(listener)

    const first = await service.bookmarkPage('https://user:pw@a.example/doc#s', '  Doc  ')
    expect(first.created).toBe(true)
    expect(first.bookmark).toMatchObject({ url: 'https://a.example/doc#s', title: 'Doc' })
    expect(service.isBookmarked('https://a.example/doc#s')).toBe(true)
    expect(service.isBookmarked('https://other:pw@a.example/doc#s')).toBe(true)
    expect(service.isBookmarked('https://a.example/doc')).toBe(false)

    const again = await service.bookmarkPage('https://a.example/doc#s', 'Other title')
    expect(again).toEqual({ bookmark: first.bookmark, created: false })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('refuses non-web pages', async () => {
    const { service } = await setup()
    for (const url of ['dainamo://history/', 'about:blank', 'file:///etc/hosts', 'javascript:x']) {
      await expect(service.bookmarkPage(url, 'x')).rejects.toBeInstanceOf(InvalidBookmarkUrlError)
    }
    expect(await service.list()).toEqual([])
  })

  it('loads existing bookmarks for the star', async () => {
    const { repository } = await setup()
    await repository.add({ url: 'https://a.example/', title: 'A', parentId: repository.roots.bar })
    const service = await createBookmarkService(repository, testLogger())
    expect(service.isBookmarked('https://a.example/')).toBe(true)
  })

  it('updates titles and URLs, keeping the star in step', async () => {
    const { service } = await setup()
    const { bookmark } = await service.bookmarkPage('https://a.example/', 'A')
    const listener = vi.fn()
    service.onChange(listener)

    const renamed = await service.update(bookmark.id, {
      title: 'x'.repeat(MAX_BOOKMARK_TITLE_LENGTH + 1),
    })
    expect(renamed.title).toHaveLength(MAX_BOOKMARK_TITLE_LENGTH)
    await service.update(bookmark.id, { url: 'https://u:p@b.example/' })
    expect(service.isBookmarked('https://a.example/')).toBe(false)
    expect(service.isBookmarked('https://b.example/')).toBe(true)
    expect(listener).toHaveBeenCalledTimes(2)

    await expect(
      service.update(bookmark.id, { url: 'javascript:alert(1)' }),
    ).rejects.toBeInstanceOf(InvalidBookmarkUrlError)
    await expect(service.update(999, { title: 'x' })).rejects.toBeInstanceOf(BookmarkNotFoundError)
  })

  it('keeps a URL starred while any of its bookmarks remains', async () => {
    const { service, repository } = await setup()
    const { bookmark } = await service.bookmarkPage('https://a.example/', 'A')
    const duplicate = await repository.add({
      url: 'https://a.example/',
      title: 'Copy',
      parentId: repository.roots.other,
    })
    const reloaded = await createBookmarkService(repository, testLogger())
    await reloaded.remove(bookmark.id)
    expect(reloaded.isBookmarked('https://a.example/')).toBe(true)
    await reloaded.remove(duplicate.id)
    expect(reloaded.isBookmarked('https://a.example/')).toBe(false)
    await expect(reloaded.remove(duplicate.id)).resolves.toBeUndefined()
    expect(reloaded.urls()).toEqual(new Set())
  })

  it('reports URLs no bookmark has any more', async () => {
    const { service } = await setup()
    const released = vi.fn()
    service.onUrlReleased(released)
    const { bookmark: a } = await service.bookmarkPage('https://a.example/', 'A')
    const { bookmark: b } = await service.bookmarkPage('https://b.example/', 'B')
    await service.update(a.id, { title: 'Renamed' })
    expect(released).not.toHaveBeenCalled()
    await service.update(a.id, { url: 'https://c.example/' })
    expect(released).toHaveBeenLastCalledWith(['https://a.example/'])
    await service.remove(b.id)
    expect(released).toHaveBeenLastCalledWith(['https://b.example/'])
    await service.remove(b.id)
    expect(released).toHaveBeenCalledTimes(2)
  })

  it('puts new star bookmarks in the bar, or in the folder last chosen for one (D-054)', async () => {
    const db = openTestDatabase()
    const repository = createBookmarkRepository(db)
    let chosen: number | null = null
    const store = {
      get: () => chosen,
      set: vi.fn((folderId: number) => {
        chosen = folderId
        return Promise.resolve()
      }),
    }
    const service = await createBookmarkService(repository, testLogger(), store)
    const { bar } = repository.roots
    expect(await service.defaultFolder()).toBe(bar)
    const { bookmark: a } = await service.bookmarkPage('https://a.example/', 'A')
    expect((await repository.node(a.id))?.parentId).toBe(bar)

    const folder = await service.createFolder(repository.roots.other, 'Reading')
    // A move from the bookmarks page is not a choice for new bookmarks.
    await service.move(a.id, folder.id, 0)
    expect(store.set).not.toHaveBeenCalled()
    await service.move(a.id, folder.id, 0, { remember: true })
    expect(store.set).toHaveBeenCalledWith(folder.id)
    const { bookmark: b } = await service.bookmarkPage('https://b.example/', 'B')
    expect((await repository.node(b.id))?.parentId).toBe(folder.id)

    // The remembered folder is gone: back to the bar.
    await service.remove(folder.id)
    expect(await service.defaultFolder()).toBe(bar)
  })

  it('removing a folder unstars and releases the URLs only it held', async () => {
    const { service, repository } = await setup()
    const released = vi.fn()
    service.onUrlReleased(released)
    const folder = await service.createFolder(repository.roots.bar, 'F')
    const inner = await service.createFolder(folder.id, 'Inner')
    await service.addBookmark(folder.id, 'https://a.example/', 'A')
    await service.addBookmark(inner.id, 'https://b.example/', 'B')
    await service.addBookmark(repository.roots.other, 'https://b.example/', 'B elsewhere')
    expect(await service.contentsOf(folder.id)).toEqual({ bookmarks: 2, folders: 1 })
    await service.remove(folder.id)
    expect(released.mock.calls).toEqual([[['https://a.example/']]])
    expect(service.isBookmarked('https://a.example/')).toBe(false)
    expect(service.isBookmarked('https://b.example/')).toBe(true)
  })

  it('renames folders, never roots, and refuses URLs on folders', async () => {
    const { service, repository } = await setup()
    const folder = await service.createFolder(repository.roots.bar, '  Work\nstuff ')
    expect(folder.title).toBe('Work stuff')
    expect(await service.update(folder.id, { title: 'Play' })).toMatchObject({ title: 'Play' })
    await expect(service.update(folder.id, { url: 'https://a.example/' })).rejects.toBeInstanceOf(
      InvalidBookmarkUrlError,
    )
    await expect(service.update(repository.roots.bar, { title: 'Mine' })).rejects.toBeInstanceOf(
      BookmarkNotFoundError,
    )
    await expect(service.addBookmark(folder.id, 'javascript:alert(1)', 'x')).rejects.toBeInstanceOf(
      InvalidBookmarkUrlError,
    )
    await expect(service.children(999)).rejects.toBeInstanceOf(BookmarkNotFoundError)
  })

  it('imports a tree into the bar and stars its URLs', async () => {
    const { service, repository } = await setup()
    const listener = vi.fn()
    service.onChange(listener)
    const result = await service.importTree('Imported (2026-11-30)', [
      { kind: 'url', title: 'A', url: 'https://a.example/' },
      {
        kind: 'folder',
        title: 'F',
        children: [{ kind: 'url', title: 'B', url: 'https://b.example/' }],
      },
    ])
    expect(result).toMatchObject({ bookmarks: 2, folders: 2 })
    expect(result.folder.parentId).toBe(repository.roots.bar)
    expect(service.isBookmarked('https://b.example/')).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)
    const exported = await service.exportTree()
    expect(exported.bar.kind === 'folder' && exported.bar.children.map((c) => c.title)).toEqual([
      'Imported (2026-11-30)',
    ])
  })

  it('refuses an imported tree holding a non-web URL, adding nothing', async () => {
    const { service } = await setup()
    for (const url of ['javascript:alert(1)', 'file:///etc/hosts', 'HTTPS://A.example']) {
      await expect(
        service.importTree('Imported', [
          { kind: 'url', title: 'A', url: 'https://a.example/' },
          { kind: 'folder', title: 'F', children: [{ kind: 'url', title: 'X', url }] },
        ]),
      ).rejects.toBeInstanceOf(InvalidBookmarkUrlError)
    }
    await expect(service.count()).resolves.toBe(0)
  })

  it('imports a tree in batches, parents across batch boundaries included (D-070)', async () => {
    const { service, repository } = await setup()
    const listener = vi.fn()
    service.onChange(listener)
    const pause = vi.fn(() => Promise.resolve())
    const result = await service.importTreeInBatches(
      'Imported from Firefox (2026-12-01)',
      [
        {
          kind: 'folder',
          title: 'Outer‮',
          children: [
            { kind: 'url', title: 'A', url: 'https://a.example/' },
            {
              kind: 'folder',
              title: 'Inner',
              children: [
                { kind: 'url', title: 'B', url: 'https://b.example/' },
                { kind: 'url', title: 'C', url: 'https://c.example/' },
              ],
            },
          ],
        },
        { kind: 'url', title: 'D', url: 'https://d.example/' },
      ],
      { batchSize: 2, pause, stopped: () => false },
    )
    expect(result).toMatchObject({ bookmarks: 4, folders: 3, complete: true })
    // Six nodes in batches of two: a pause before each later batch.
    expect(pause).toHaveBeenCalledTimes(2)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(service.isBookmarked('https://c.example/')).toBe(true)
    const tree = await repository.subtree(result.folder.id)
    const titles = (node: typeof tree): unknown =>
      node === null
        ? null
        : node.kind === 'folder'
          ? [node.title, node.children.map((child) => titles(child))]
          : node.title
    expect(titles(tree)).toEqual([
      'Imported from Firefox (2026-12-01)',
      [['Outer', ['A', ['Inner', ['B', 'C']]]], 'D'],
    ])
  })

  it('stops between batches when asked and keeps what it saved', async () => {
    const { service } = await setup()
    let batches = 0
    const result = await service.importTreeInBatches(
      'Imported',
      Array.from({ length: 10 }, (_, index) => ({
        kind: 'url' as const,
        title: String(index),
        url: `https://e${String(index)}.example/`,
      })),
      {
        batchSize: 3,
        pause: () => {
          batches += 1
          return Promise.resolve()
        },
        stopped: () => batches >= 2,
      },
    )
    expect(result).toMatchObject({ bookmarks: 6, folders: 1, complete: false })
    await expect(service.count()).resolves.toBe(7)
  })

  it('stops a batched import whose folder was deleted meanwhile, reporting what it added', async () => {
    const { service, repository } = await setup()
    let folderId = -1
    const result = await service.importTreeInBatches(
      'Imported',
      Array.from({ length: 10 }, (_, index) => ({
        kind: 'url' as const,
        title: String(index),
        url: `https://e${String(index)}.example/`,
      })),
      {
        batchSize: 4,
        pause: async () => {
          const [folder] = (await repository.children(repository.roots.bar)).slice(-1)
          folderId = folder?.id ?? -1
          await service.remove(folderId)
        },
        stopped: () => false,
      },
    )
    expect(result).toMatchObject({ bookmarks: 4, complete: false, refused: 'not-found' })
    expect(result.folder.id).toBe(folderId)
    await expect(service.count()).resolves.toBe(0)
    expect(service.isBookmarked('https://e0.example/')).toBe(false)
  })

  it('refuses a batched import that would pass the bookmark limit, adding nothing', async () => {
    const { service } = await setup()
    const tree = Array.from({ length: MAX_BOOKMARK_NODES }, (_, index) => ({
      kind: 'url' as const,
      title: '',
      url: `https://e${String(index)}.example/`,
    }))
    await expect(
      service.importTreeInBatches('Imported', tree, {
        batchSize: 1000,
        pause: () => Promise.resolve(),
        stopped: () => false,
      }),
    ).rejects.toMatchObject({ code: 'too-many' })
    await expect(service.count()).resolves.toBe(0)
  })

  it('removes control, bidi, zero-width and BOM characters from titles (D-058)', () => {
    expect(cleanBookmarkTitle('\uFEFFPay\u202Egnp.exe\u0085 now\u200B\u2060!\u0007')).toBe(
      'Paygnp.exe now!',
    )
    expect(cleanBookmarkTitle(' a\n\t b\u2028c ')).toBe('a b c')
    // The limit never splits a surrogate pair.
    const cut = cleanBookmarkTitle(`${'x'.repeat(MAX_BOOKMARK_TITLE_LENGTH - 1)}😀tail`)
    expect(cut).toBe('x'.repeat(MAX_BOOKMARK_TITLE_LENGTH - 1))
    const kept = cleanBookmarkTitle(`${'x'.repeat(MAX_BOOKMARK_TITLE_LENGTH - 2)}😀tail`)
    expect(kept.endsWith('😀')).toBe(true)
    expect(kept).toHaveLength(MAX_BOOKMARK_TITLE_LENGTH)
  })

  it('cleans titles when they are written and imported', async () => {
    const { service, repository } = await setup()
    const { bookmark } = await service.bookmarkPage('https://a.example/', 'A\u202Eb')
    expect(bookmark.title).toBe('Ab')
    await expect(service.update(bookmark.id, { title: '\u200Bc\u0085' })).resolves.toMatchObject({
      title: 'c',
    })
    const folder = await service.createFolder(repository.roots.bar, 'F\uFEFF')
    expect(folder.title).toBe('F')
    const imported = await service.importTree('Imported', [
      {
        kind: 'folder',
        title: 'In\u202Dner',
        children: [{ kind: 'url', title: '\u0085X\u200F', url: 'https://x.example/' }],
      },
    ])
    const tree = await repository.subtree(imported.folder.id)
    const inner = tree?.kind === 'folder' ? tree.children[0] : undefined
    expect(inner?.title).toBe('Inner')
    expect(inner?.kind === 'folder' && inner.children[0]?.title).toBe('X')
  })

  it('refuses empty folder names, but not empty bookmark titles', async () => {
    const { service, repository } = await setup()
    const folder = await service.createFolder(repository.roots.bar, 'Work')
    for (const title of ['', '   ', '\u200B\u202E', '\n\t']) {
      await expect(service.update(folder.id, { title })).rejects.toMatchObject({
        code: 'empty-name',
      })
      await expect(service.createFolder(repository.roots.bar, title)).rejects.toMatchObject({
        code: 'empty-name',
      })
    }
    expect((await repository.node(folder.id))?.title).toBe('Work')
    const { bookmark } = await service.bookmarkPage('https://a.example/', 'A')
    await expect(service.update(bookmark.id, { title: '' })).resolves.toMatchObject({ title: '' })
  })
})
