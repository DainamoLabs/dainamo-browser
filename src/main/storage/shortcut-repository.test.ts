import { describe, expect, it } from 'vitest'
import { migrate } from './migrate'
import { MIGRATIONS } from './migrations'
import { createShortcutRepository } from './shortcut-repository'
import { openTestDatabase, testLogger } from './testing'
import { DatabaseSync } from 'node:sqlite'

const DEFAULTS = [
  { url: 'https://www.youtube.com/', title: 'YouTube' },
  { url: 'https://github.com/', title: 'GitHub' },
  { url: 'https://www.reddit.com/', title: 'Reddit' },
  { url: 'https://x.com/', title: 'X' },
]

const setup = ({ empty = true } = {}) => {
  let time = 0
  const db = openTestDatabase()
  if (empty) db.exec('DELETE FROM shortcuts')
  const shortcuts = createShortcutRepository(db, () => (time += 1))
  return { db, shortcuts }
}

const urls = (list: readonly { url: string }[]) => list.map((shortcut) => shortcut.url)

describe('default shortcuts', () => {
  it('are installed by the migration, in order, as not user-chosen', async () => {
    const { shortcuts } = setup({ empty: false })
    expect(
      (await shortcuts.list()).map(({ url, title, userChosen }) => ({ url, title, userChosen })),
    ).toEqual(DEFAULTS.map((shortcut) => ({ ...shortcut, userChosen: false })))
  })

  it('become user-chosen when their URL changes, not when renamed', async () => {
    const { shortcuts } = setup({ empty: false })
    const [youtube, github] = await shortcuts.list()
    if (youtube === undefined || github === undefined) throw new Error('missing defaults')
    expect(await shortcuts.update(youtube.id, { title: 'Videos' })).toMatchObject({
      userChosen: false,
    })
    expect(await shortcuts.update(youtube.id, { url: youtube.url, title: 'Tube' })).toMatchObject({
      userChosen: false,
    })
    expect(await shortcuts.update(github.id, { url: 'https://github.com/dainamo' })).toMatchObject({
      userChosen: true,
    })
    // Pointing it back does not make it a default again.
    expect(await shortcuts.update(github.id, { url: github.url })).toMatchObject({
      userChosen: true,
    })
    const added = await shortcuts.add({ url: 'https://a.example/', title: '' }, 24)
    expect(added?.userChosen).toBe(true)
  })

  it('are installed when an existing profile upgrades, and only then', async () => {
    const db = new DatabaseSync(':memory:')
    migrate(db, MIGRATIONS.slice(0, 3), testLogger())
    migrate(db, MIGRATIONS, testLogger())
    const shortcuts = createShortcutRepository(db)
    expect(urls(await shortcuts.list())).toEqual(urls(DEFAULTS))

    // A user who removes them all keeps an empty list: migrating again installs nothing.
    for (const { id } of await shortcuts.list()) await shortcuts.remove(id)
    migrate(db, MIGRATIONS, testLogger())
    expect(await shortcuts.list()).toEqual([])
  })
})

describe('shortcut repository', () => {
  it('adds shortcuts at the end and lists them in order', async () => {
    const { db, shortcuts } = setup()
    const a = await shortcuts.add({ url: 'https://a.example/', title: 'A' }, 24)
    const b = await shortcuts.add({ url: 'https://b.example/', title: 'B' }, 24)
    expect(a).toMatchObject({ url: 'https://a.example/', title: 'A' })
    expect(typeof a?.id).toBe('number')
    expect(await shortcuts.list()).toEqual([a, b])
    expect(db.prepare('SELECT position, created_at FROM shortcuts ORDER BY id').all()).toEqual([
      { position: 0, created_at: 1 },
      { position: 1, created_at: 2 },
    ])
  })

  it('refuses to add beyond the limit', async () => {
    const { shortcuts } = setup()
    for (let i = 0; i < 3; i += 1) {
      expect(await shortcuts.add({ url: `https://${i}.example/`, title: '' }, 3)).not.toBeNull()
    }
    expect(await shortcuts.add({ url: 'https://more.example/', title: '' }, 3)).toBeNull()
    expect(await shortcuts.list()).toHaveLength(3)
  })

  it('updates the title and URL, and reports unknown ids', async () => {
    const { db, shortcuts } = setup()
    const added = await shortcuts.add({ url: 'https://a.example/', title: 'A' }, 24)
    if (added === null) throw new Error('not added')
    expect(await shortcuts.update(added.id, { title: 'Renamed' })).toEqual({
      ...added,
      title: 'Renamed',
    })
    expect(await shortcuts.update(added.id, { url: 'https://b.example/' })).toEqual({
      id: added.id,
      url: 'https://b.example/',
      title: 'Renamed',
      userChosen: true,
    })
    expect(db.prepare('SELECT updated_at FROM shortcuts').get()).toEqual({ updated_at: 3 })
    expect(await shortcuts.update(999, { title: 'x' })).toBeNull()
  })

  it('removes shortcuts', async () => {
    const { shortcuts } = setup()
    const added = await shortcuts.add({ url: 'https://a.example/', title: 'A' }, 24)
    if (added === null) throw new Error('not added')
    expect(await shortcuts.remove(added.id)).toEqual(added)
    expect(await shortcuts.remove(added.id)).toBeNull()
    expect(await shortcuts.list()).toEqual([])
  })

  it('moves a shortcut, clamping the index and rewriting positions densely', async () => {
    const { db, shortcuts } = setup()
    for (const host of ['a', 'b', 'c', 'd']) {
      await shortcuts.add({ url: `https://${host}.example/`, title: host }, 24)
    }
    const [a, b, c, d] = await shortcuts.list()
    if (a === undefined || b === undefined || c === undefined || d === undefined) {
      throw new Error('missing shortcuts')
    }
    expect(await shortcuts.move(a.id, 2)).toEqual([b, c, a, d])
    expect(await shortcuts.move(d.id, 0)).toEqual([d, b, c, a])
    expect(await shortcuts.move(b.id, 99)).toEqual([d, c, a, b])
    expect(await shortcuts.list()).toEqual([d, c, a, b])
    expect(
      db
        .prepare('SELECT position FROM shortcuts ORDER BY position')
        .all()
        .map((row) => {
          return (row as { position: number }).position
        }),
    ).toEqual([0, 1, 2, 3])
    expect(await shortcuts.move(999, 0)).toBeNull()

    // A shortcut added after moves goes to the end.
    const e = await shortcuts.add({ url: 'https://e.example/', title: 'e' }, 24)
    expect((await shortcuts.list()).at(-1)).toEqual(e)
  })
})
