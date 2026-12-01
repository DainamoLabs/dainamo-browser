import { describe, expect, it, vi } from 'vitest'
import { createMutedSiteRepository, MAX_MUTED_SITES } from '../storage/muted-site-repository'
import { openTestDatabase, testLogger } from '../storage/testing'
import {
  createMutedSites,
  createPrivateMutedSites,
  isMuteOrigin,
  muteOriginOf,
} from './muted-sites'

describe('mute origins', () => {
  it('are the origins of http(s) pages only', () => {
    expect(muteOriginOf('https://Video.Example:8443/watch?v=1')).toBe('https://video.example:8443')
    expect(muteOriginOf('http://a.example/')).toBe('http://a.example')
    expect(muteOriginOf('dainamo://newtab/')).toBeNull()
    expect(muteOriginOf('data:text/html,x')).toBeNull()
    expect(muteOriginOf('file:///tmp/a.html')).toBeNull()
    expect(isMuteOrigin('https://a.example')).toBe(true)
    expect(isMuteOrigin('https://a.example/')).toBe(false)
    expect(isMuteOrigin('https://user@a.example')).toBe(false)
    expect(isMuteOrigin('dainamo://settings')).toBe(false)
  })
})

describe('muted sites', () => {
  it('mutes and unmutes sites, notifies, and keeps them across a restart', async () => {
    const db = openTestDatabase()
    let now = 10
    const sites = await createMutedSites(createMutedSiteRepository(db), testLogger(), () => now)
    const changes: [string, boolean][] = []
    sites.onChange((origin, muted) => changes.push([origin, muted]))

    await sites.setMuted('https://b.example', true)
    now = 20
    await sites.setMuted('https://a.example', true)
    // Muting again changes nothing; invalid origins are ignored.
    await sites.setMuted('https://a.example', true)
    await sites.setMuted('not an origin', true)
    expect(sites.isMuted('https://a.example')).toBe(true)
    expect(sites.list()).toEqual([
      { origin: 'https://a.example', mutedAt: 20 },
      { origin: 'https://b.example', mutedAt: 10 },
    ])
    await sites.setMuted('https://b.example', false)
    expect(changes).toEqual([
      ['https://b.example', true],
      ['https://a.example', true],
      ['https://b.example', false],
    ])

    const reopened = await createMutedSites(createMutedSiteRepository(db), testLogger())
    expect(reopened.list()).toEqual([{ origin: 'https://a.example', mutedAt: 20 }])
  })

  it(`keeps at most ${MAX_MUTED_SITES} sites, forgetting the oldest`, async () => {
    const db = openTestDatabase()
    const insert = db.prepare('INSERT INTO muted_sites VALUES (?, ?)')
    for (let i = 0; i < MAX_MUTED_SITES; i += 1) insert.run(`https://s${i}.example`, i + 1)
    const sites = await createMutedSites(createMutedSiteRepository(db), testLogger(), () => 1e9)
    const changes: [string, boolean][] = []
    sites.onChange((origin, muted) => changes.push([origin, muted]))
    await sites.setMuted('https://new.example', true)
    expect(sites.isMuted('https://s0.example')).toBe(false)
    expect(sites.list()).toHaveLength(MAX_MUTED_SITES)
    expect(changes).toEqual([
      ['https://new.example', true],
      ['https://s0.example', false],
    ])
  })

  it('skips stored rows that are not origins', async () => {
    const db = openTestDatabase()
    db.prepare("INSERT INTO muted_sites VALUES ('javascript:alert(1)', 1)").run()
    const sites = await createMutedSites(createMutedSiteRepository(db), testLogger())
    expect(sites.list()).toEqual([])
  })

  it('logs and rethrows a failed write, keeping the change for this run', async () => {
    const log = testLogger()
    const failing = {
      all: () => Promise.resolve([]),
      add: () => Promise.reject(new Error('disk full')),
      remove: () => Promise.resolve(false),
    }
    const sites = await createMutedSites(failing, log)
    await expect(sites.setMuted('https://a.example', true)).rejects.toThrow('disk full')
    expect(sites.isMuted('https://a.example')).toBe(true)
    expect(log.error).toHaveBeenCalledTimes(1)
  })
})

describe('private muted sites', () => {
  it('read the profile, keep their own changes in memory, and never write', async () => {
    const db = openTestDatabase()
    const profile = await createMutedSites(createMutedSiteRepository(db), testLogger())
    await profile.setMuted('https://a.example', true)
    const privateSites = createPrivateMutedSites(profile)
    const heard = vi.fn()
    privateSites.onChange(heard)

    expect(privateSites.isMuted('https://a.example')).toBe(true)
    await privateSites.setMuted('https://b.example', true)
    await privateSites.setMuted('https://a.example', false)
    expect(privateSites.isMuted('https://b.example')).toBe(true)
    expect(privateSites.isMuted('https://a.example')).toBe(false)
    // Nothing reached the profile.
    expect(profile.isMuted('https://b.example')).toBe(false)
    expect(profile.isMuted('https://a.example')).toBe(true)
    expect(db.prepare('SELECT origin FROM muted_sites').all()).toEqual([
      { origin: 'https://a.example' },
    ])
    expect(privateSites.list()).toEqual([])

    // Profile changes show unless a private window decided for that site.
    heard.mockClear()
    await profile.setMuted('https://c.example', true)
    await profile.setMuted('https://a.example', false)
    expect(heard.mock.calls).toEqual([['https://c.example', true]])
    privateSites.dispose()
    await profile.setMuted('https://d.example', true)
    expect(heard).toHaveBeenCalledTimes(1)
  })
})
