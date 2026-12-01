import { describe, expect, it } from 'vitest'
import { createSitePermissionService } from '../services/site-permissions'
import { createSitePermissionRepository, MAX_SITE_PERMISSIONS } from './site-permission-repository'
import { openTestDatabase, testLogger } from './testing'

describe('site permission repository', () => {
  it('stores, replaces and removes decisions', async () => {
    const db = openTestDatabase()
    const repo = createSitePermissionRepository(db)
    await repo.set('https://a.example', ['camera', 'microphone'], 'allow', 1)
    await repo.set('https://a.example', ['camera'], 'block', 2)
    expect(await repo.all()).toEqual([
      { origin: 'https://a.example', permission: 'camera', decision: 'block', updatedAt: 2 },
      { origin: 'https://a.example', permission: 'microphone', decision: 'allow', updatedAt: 1 },
    ])
    expect(await repo.remove('https://a.example', 'camera')).toBe(true)
    expect(await repo.remove('https://a.example', 'camera')).toBe(false)
    expect(await repo.all()).toHaveLength(1)
  })

  it('skips rows it does not understand', async () => {
    const db = openTestDatabase()
    db.prepare(
      "INSERT INTO site_permissions VALUES ('https://a.example', 'midi', 'allow', 1)",
    ).run()
    expect(await createSitePermissionRepository(db).all()).toEqual([])
  })

  it('keeps the most recent decisions when full', async () => {
    const db = openTestDatabase()
    const repo = createSitePermissionRepository(db)
    const pruned = []
    for (let i = 0; i < MAX_SITE_PERMISSIONS + 5; i += 1) {
      pruned.push(...(await repo.set(`https://s${i}.example`, ['geolocation'], 'allow', i)))
    }
    expect(pruned).toEqual(
      [0, 1, 2, 3, 4].map((i) => ({ origin: `https://s${i}.example`, permission: 'geolocation' })),
    )
    const all = await repo.all()
    expect(all).toHaveLength(MAX_SITE_PERMISSIONS)
    expect(all.some((entry) => entry.origin === 'https://s0.example')).toBe(false)
    expect(
      all.some((entry) => entry.origin === `https://s${MAX_SITE_PERMISSIONS + 4}.example`),
    ).toBe(true)
  })
})

describe('site permission service', () => {
  it('answers from memory, survives a reload and forgets on revoke', async () => {
    const db = openTestDatabase()
    const service = await createSitePermissionService(
      createSitePermissionRepository(db),
      testLogger(),
      () => 42,
    )
    expect(service.decision('https://a.example', 'geolocation')).toBeUndefined()
    await service.remember('https://a.example', ['geolocation'], 'allow')
    await service.remember('https://b.example', ['notifications'], 'block')
    expect(service.decision('https://a.example', 'geolocation')).toBe('allow')
    // Another origin's answer never applies.
    expect(service.decision('https://b.example', 'geolocation')).toBeUndefined()

    const reloaded = await createSitePermissionService(
      createSitePermissionRepository(db),
      testLogger(),
    )
    expect(reloaded.list()).toEqual([
      { origin: 'https://a.example', permission: 'geolocation', decision: 'allow', updatedAt: 42 },
      {
        origin: 'https://b.example',
        permission: 'notifications',
        decision: 'block',
        updatedAt: 42,
      },
    ])
    expect(await reloaded.revoke('https://a.example', 'geolocation')).toBe(true)
    expect(reloaded.decision('https://a.example', 'geolocation')).toBeUndefined()
    expect(await reloaded.revoke('https://a.example', 'geolocation')).toBe(false)
  })

  it('forgets in memory what storage pruned', async () => {
    const db = openTestDatabase()
    let clock = 0
    const service = await createSitePermissionService(
      createSitePermissionRepository(db),
      testLogger(),
      () => (clock += 1),
    )
    for (let i = 0; i <= MAX_SITE_PERMISSIONS; i += 1) {
      await service.remember(`https://s${i}.example`, ['camera'], 'block')
    }
    expect(service.decision('https://s0.example', 'camera')).toBeUndefined()
    expect(service.decision('https://s1.example', 'camera')).toBe('block')
    expect(service.list()).toHaveLength(MAX_SITE_PERMISSIONS)
  })

  it('applies a decision for this run even if storing it fails', async () => {
    const log = testLogger()
    const service = await createSitePermissionService(
      {
        all: () => Promise.resolve([]),
        set: () => Promise.reject(new Error('disk full')),
        remove: () => Promise.resolve(false),
      },
      log,
    )
    await expect(service.remember('https://a.example', ['camera'], 'block')).rejects.toThrow(
      'disk full',
    )
    expect(service.decision('https://a.example', 'camera')).toBe('block')
    expect(log.error).toHaveBeenCalled()
  })
})
