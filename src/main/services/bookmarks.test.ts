import { describe, expect, it, vi } from 'vitest'
import { createBookmarkRepository } from '../storage/bookmark-repository'
import { openTestDatabase, testLogger } from '../storage/testing'
import {
  BookmarkNotFoundError,
  createBookmarkService,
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
    await repository.add({ url: 'https://a.example/', title: 'A' })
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
    const duplicate = await repository.add({ url: 'https://a.example/', title: 'Copy' })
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
    expect(released).toHaveBeenLastCalledWith('https://a.example/')
    await service.remove(b.id)
    expect(released).toHaveBeenLastCalledWith('https://b.example/')
    await service.remove(b.id)
    expect(released).toHaveBeenCalledTimes(2)
  })
})
