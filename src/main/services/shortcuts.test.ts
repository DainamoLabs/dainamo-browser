import { describe, expect, it, vi } from 'vitest'
import { MAX_SHORTCUT_TITLE_LENGTH, MAX_SHORTCUTS } from '@shared/shortcuts'
import { createShortcutRepository } from '../storage/shortcut-repository'
import { openTestDatabase, testLogger } from '../storage/testing'
import {
  createShortcutService,
  InvalidShortcutUrlError,
  ShortcutLimitError,
  ShortcutNotFoundError,
} from './shortcuts'

const setup = async ({ empty = true } = {}) => {
  const db = openTestDatabase()
  if (empty) db.exec('DELETE FROM shortcuts')
  const repository = createShortcutRepository(db)
  const service = await createShortcutService(repository, testLogger())
  return { db, repository, service }
}

describe('shortcut service', () => {
  it('normalises URLs and titles', async () => {
    const { service } = await setup()
    expect(await service.add({ url: '  github.com/dainamo  ', title: '  Code  ' })).toMatchObject({
      url: 'https://github.com/dainamo',
      title: 'Code',
    })
    expect(
      await service.add({ url: 'https://user:secret@a.example/x#frag', title: '' }),
    ).toMatchObject({ url: 'https://a.example/x#frag', title: '' })
    expect(await service.add({ url: 'localhost:3000', title: 'Dev' })).toMatchObject({
      url: 'http://localhost:3000/',
    })
    const long = await service.add({ url: 'https://b.example/', title: 'x'.repeat(500) })
    expect(long.title).toHaveLength(MAX_SHORTCUT_TITLE_LENGTH)
  })

  it.each([
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,hi',
    'dainamo://settings/',
    'about:blank',
    'mailto:a@b.example',
    'hello world',
    'user@example.com',
    `https://a.example/${'x'.repeat(8200)}`,
    '',
  ])('refuses %s', async (url) => {
    const { service } = await setup()
    await expect(service.add({ url, title: 'x' })).rejects.toBeInstanceOf(InvalidShortcutUrlError)
    expect(await service.list()).toEqual([])
  })

  it(`holds at most ${MAX_SHORTCUTS} shortcuts`, async () => {
    const { service } = await setup({ empty: false })
    const existing = (await service.list()).length
    for (let i = existing; i < MAX_SHORTCUTS; i += 1) {
      await service.add({ url: `https://${i}.example/`, title: '' })
    }
    await expect(
      service.add({ url: 'https://one-more.example/', title: '' }),
    ).rejects.toBeInstanceOf(ShortcutLimitError)
    expect(await service.list()).toHaveLength(MAX_SHORTCUTS)
  })

  it('updates, moves and removes, and reports unknown ids', async () => {
    const { service } = await setup()
    const a = await service.add({ url: 'https://a.example/', title: 'A' })
    const b = await service.add({ url: 'https://b.example/', title: 'B' })
    expect(await service.update(a.id, { title: 'Renamed', url: 'c.example' })).toEqual({
      id: a.id,
      title: 'Renamed',
      url: 'https://c.example/',
      userChosen: true,
    })
    await expect(service.update(a.id, { url: 'javascript:x' })).rejects.toBeInstanceOf(
      InvalidShortcutUrlError,
    )
    await expect(service.update(999, { title: 'x' })).rejects.toBeInstanceOf(ShortcutNotFoundError)
    expect((await service.move(b.id, 0)).map((s) => s.id)).toEqual([b.id, a.id])
    await expect(service.move(999, 0)).rejects.toBeInstanceOf(ShortcutNotFoundError)
    await service.remove(b.id)
    await service.remove(b.id)
    expect((await service.list()).map((s) => s.id)).toEqual([a.id])
  })

  it('knows every shortcut URL and reports the ones no shortcut has any more', async () => {
    const { repository, service } = await setup()
    const released = vi.fn()
    service.onUrlReleased(released)
    const a = await service.add({ url: 'https://a.example/', title: 'A' })
    const twin = await service.add({ url: 'https://a.example/', title: 'Twin' })
    expect(service.urls()).toEqual(new Set(['https://a.example/']))

    await service.remove(twin.id)
    expect(released).not.toHaveBeenCalled()
    await service.update(a.id, { url: 'https://b.example/' })
    expect(released).toHaveBeenCalledWith('https://a.example/')
    expect(service.urls()).toEqual(new Set(['https://b.example/']))
    await service.remove(a.id)
    expect(released).toHaveBeenLastCalledWith('https://b.example/')
    expect(service.urls()).toEqual(new Set())

    // Loaded at startup, too.
    await repository.add({ url: 'https://d.example/', title: '' }, MAX_SHORTCUTS)
    const reloaded = await createShortcutService(repository, testLogger())
    expect(reloaded.urls()).toEqual(new Set(['https://d.example/']))
  })

  it('leaves untouched defaults out of the saved URLs until the user re-points them', async () => {
    const { service } = await setup({ empty: false })
    const released = vi.fn()
    service.onUrlReleased(released)
    expect(service.urls()).toEqual(new Set())

    const [youtube, github, reddit] = await service.list()
    if (youtube === undefined || github === undefined || reddit === undefined) {
      throw new Error('missing defaults')
    }
    await service.update(youtube.id, { title: 'Videos' })
    expect(service.urls()).toEqual(new Set())
    await service.update(github.id, { url: 'https://github.com/dainamo' })
    expect(service.urls()).toEqual(new Set(['https://github.com/dainamo']))
    // Removing a default releases nothing: its icon link was only ever history's.
    await service.remove(reddit.id)
    expect(released).not.toHaveBeenCalled()
    // A user-added shortcut to a default's site is saved.
    await service.add({ url: 'https://www.youtube.com/', title: 'Mine' })
    expect(service.urls()).toEqual(
      new Set(['https://github.com/dainamo', 'https://www.youtube.com/']),
    )
  })
})
