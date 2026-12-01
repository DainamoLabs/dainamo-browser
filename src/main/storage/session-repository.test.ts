import { describe, expect, it } from 'vitest'
import { createSessionRepository, MAX_SAVED_TABS, type SavedWindow } from './session-repository'
import { openTestDatabase, testLogger } from './testing'

const tab = (urls: string[], index = urls.length - 1, title = 'T') => ({
  entries: urls.map((url, i) => ({ url, title: `P${i}` })),
  index,
  title,
})

describe('session repository', () => {
  it('saves and loads windows, tabs, order, active tab and entries', async () => {
    const repository = createSessionRepository(openTestDatabase(), testLogger())
    const windows: SavedWindow[] = [
      {
        tabs: [
          tab(['https://a.example/', 'https://b.example/'], 0, 'A'),
          tab(['dainamo://settings/'], 0, 'Settings'),
        ],
        activeIndex: 1,
      },
      { tabs: [tab(['about:blank'])], activeIndex: 0 },
    ]
    await repository.save(windows)
    await expect(repository.load()).resolves.toEqual(windows)
  })

  it('keeps the pinned flag of each tab (D-055)', async () => {
    const repository = createSessionRepository(openTestDatabase(), testLogger())
    const windows: SavedWindow[] = [
      {
        tabs: [{ ...tab(['https://a.example/']), pinned: true }, tab(['https://b.example/'])],
        activeIndex: 1,
      },
    ]
    await repository.save(windows)
    await expect(repository.load()).resolves.toEqual(windows)
  })

  it('replaces the previous save and can be cleared', async () => {
    const repository = createSessionRepository(openTestDatabase(), testLogger())
    await repository.save([
      { tabs: [tab(['https://a.example/']), tab(['https://b.example/'])], activeIndex: 0 },
    ])
    await repository.save([{ tabs: [tab(['https://c.example/'])], activeIndex: 0 }])
    await expect(repository.load()).resolves.toEqual([
      { tabs: [tab(['https://c.example/'])], activeIndex: 0 },
    ])
    await repository.clear()
    await expect(repository.load()).resolves.toEqual([])
  })

  it('re-sanitises what it reads and skips rows it cannot use', async () => {
    const db = openTestDatabase()
    const log = testLogger()
    const insert = db.prepare('INSERT INTO session_tabs VALUES (0, ?, ?, ?, ?, ?, 0)')
    insert.run(0, 0, 'Bad JSON', '{', 0)
    insert.run(1, 0, 'Wrong shape', JSON.stringify([{ href: 'https://a.example/' }]), 0)
    insert.run(2, 0, 'Only unsafe', JSON.stringify([{ url: 'file:///etc/passwd', title: '' }]), 0)
    insert.run(
      3,
      1,
      'Mixed',
      JSON.stringify([
        { url: 'javascript:alert(1)', title: '' },
        { url: 'https://user:pw@a.example/', title: 'A' },
      ]),
      1,
    )
    const repository = createSessionRepository(db, log)
    await expect(repository.load()).resolves.toEqual([
      {
        tabs: [{ entries: [{ url: 'https://a.example/', title: 'A' }], index: 0, title: 'Mixed' }],
        activeIndex: 0,
      },
    ])
    expect(log.warn).toHaveBeenCalledTimes(3)
  })

  it(`writes at most ${MAX_SAVED_TABS} tabs`, async () => {
    const db = openTestDatabase()
    const repository = createSessionRepository(db, testLogger())
    const many = Array.from({ length: 400 }, (_, i) => tab([`https://e.example/${i}`]))
    await repository.save([
      { tabs: many, activeIndex: 0 },
      { tabs: many, activeIndex: 0 },
    ])
    expect(db.prepare('SELECT COUNT(*) AS n FROM session_tabs').get()).toEqual({
      n: MAX_SAVED_TABS,
    })
  })
})
