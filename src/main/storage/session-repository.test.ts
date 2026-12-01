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

  it('keeps each window’s size, position and state (D-063)', async () => {
    const db = openTestDatabase()
    const repository = createSessionRepository(db, testLogger())
    const windows: SavedWindow[] = [
      {
        tabs: [tab(['https://a.example/'])],
        activeIndex: 0,
        placement: { bounds: { x: -1600, y: 40, width: 1200, height: 800 }, state: 'normal' },
      },
      {
        tabs: [tab(['https://b.example/'])],
        activeIndex: 0,
        placement: { bounds: { x: 10, y: 20, width: 900, height: 700 }, state: 'maximized' },
      },
      // Saved before D6 (or by a window without one): restored at the default place.
      { tabs: [tab(['https://c.example/'])], activeIndex: 0 },
    ]
    await repository.save(windows)
    await expect(repository.load()).resolves.toEqual(windows)
    await repository.save([{ tabs: [tab(['https://d.example/'])], activeIndex: 0 }])
    expect(db.prepare('SELECT COUNT(*) AS n FROM session_windows').get()).toEqual({ n: 0 })
    await repository.save(windows)
    await repository.clear()
    expect(db.prepare('SELECT COUNT(*) AS n FROM session_windows').get()).toEqual({ n: 0 })
  })

  it('skips implausible placements, on save and on load', async () => {
    const db = openTestDatabase()
    const repository = createSessionRepository(db, testLogger())
    await repository.save([
      {
        tabs: [tab(['https://a.example/'])],
        activeIndex: 0,
        placement: { bounds: { x: 0.5, y: 0, width: 800, height: 600 }, state: 'normal' },
      },
    ])
    expect(db.prepare('SELECT COUNT(*) AS n FROM session_windows').get()).toEqual({ n: 0 })
    db.prepare('INSERT INTO session_windows VALUES (0, 0, 0, 9999999, 600, ?)').run('normal')
    await expect(repository.load()).resolves.toEqual([
      { tabs: [tab(['https://a.example/'])], activeIndex: 0 },
    ])
  })

  it('keeps a window’s placement and its tab groups together (D-063, D-064)', async () => {
    const repository = createSessionRepository(openTestDatabase(), testLogger())
    const windows: SavedWindow[] = [
      {
        tabs: [tab(['https://a.example/']), { ...tab(['https://b.example/']), groupKey: 0 }],
        activeIndex: 1,
        placement: { bounds: { x: 10, y: 20, width: 900, height: 700 }, state: 'maximized' },
        groups: [{ key: 0, name: 'Trip', color: 'green', collapsed: true }],
      },
      {
        tabs: [{ ...tab(['https://c.example/']), groupKey: 3 }],
        activeIndex: 0,
        groups: [{ key: 3, name: '', color: 'blue', collapsed: false }],
      },
    ]
    await repository.save(windows)
    await expect(repository.load()).resolves.toEqual(windows)
  })

  it('keeps tab groups: names, colours, collapsed state and members (D-064)', async () => {
    const repository = createSessionRepository(openTestDatabase(), testLogger())
    const windows: SavedWindow[] = [
      {
        tabs: [
          { ...tab(['https://a.example/']), pinned: true },
          { ...tab(['https://b.example/']), groupKey: 0 },
          { ...tab(['https://c.example/']), groupKey: 0 },
          { ...tab(['https://d.example/']), groupKey: 3 },
          tab(['https://e.example/']),
        ],
        activeIndex: 4,
        groups: [
          { key: 0, name: 'Trip', color: 'green', collapsed: false },
          { key: 3, name: '', color: 'red', collapsed: true },
        ],
      },
      { tabs: [tab(['https://f.example/'])], activeIndex: 0 },
    ]
    await repository.save(windows)
    await expect(repository.load()).resolves.toEqual(windows)
    // Clearing removes the groups too.
    await repository.clear()
    await repository.save([{ tabs: [tab(['https://g.example/'])], activeIndex: 0 }])
    await expect(repository.load()).resolves.toEqual([
      { tabs: [tab(['https://g.example/'])], activeIndex: 0 },
    ])
  })

  it('drops group references it cannot keep: unknown keys, pinned tabs, bad colours', async () => {
    const db = openTestDatabase()
    const log = testLogger()
    const repository = createSessionRepository(db, log)
    await repository.save([
      {
        tabs: [
          { ...tab(['https://a.example/']), pinned: true, groupKey: 0 },
          { ...tab(['https://b.example/']), groupKey: 7 },
          { ...tab(['https://c.example/']), groupKey: 1 },
        ],
        activeIndex: 0,
        groups: [
          { key: 0, name: 'Unused', color: 'blue', collapsed: false },
          { key: 1, name: 'Kept\u202e', color: 'cyan', collapsed: false },
        ],
      },
    ])
    expect(db.prepare('SELECT group_key, name FROM session_tab_groups').all()).toEqual([
      { group_key: 1, name: 'Kept' },
    ])
    // A colour from a later version (or a tampered profile) drops the group, not the tabs.
    db.prepare("UPDATE session_tab_groups SET color = 'mauve'").run()
    const [window] = await repository.load()
    expect(window?.groups).toBeUndefined()
    expect(window?.tabs.map((saved) => saved.groupKey)).toEqual([undefined, undefined, undefined])
    expect(log.warn).toHaveBeenCalledTimes(1)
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
    const insert = db.prepare('INSERT INTO session_tabs VALUES (0, ?, ?, ?, ?, ?, 0, NULL)')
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
