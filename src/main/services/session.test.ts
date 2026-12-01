import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TabState, TabsSnapshot } from '@shared/ipc/contract'
import { createSettingsRepository } from '../storage/settings-repository'
import { createSessionRepository, type SavedWindow } from '../storage/session-repository'
import { openTestDatabase, testLogger } from '../storage/testing'
import { createSessionService, sessionSignature, type SessionService } from './session'
import { createSettingsService, type SettingsService } from './settings'

const windowWith = (...urls: string[]): SavedWindow => ({
  tabs: urls.map((url) => ({ entries: [{ url, title: url }], index: 0, title: url })),
  activeIndex: 0,
})

let settings: SettingsService
let open: SavedWindow[]
let service: SessionService
let repository: ReturnType<typeof createSessionRepository>
let saves: number

beforeEach(async () => {
  vi.useFakeTimers()
  const db = openTestDatabase()
  settings = await createSettingsService(createSettingsRepository(db, testLogger()), testLogger())
  await settings.set('startup.behavior', 'restore')
  const real = createSessionRepository(db, testLogger())
  saves = 0
  repository = {
    ...real,
    save: (windows) => {
      saves += 1
      return real.save(windows)
    },
  }
  open = [windowWith('https://a.example/')]
  service = createSessionService({
    repository,
    settings,
    collect: () => open,
    log: testLogger(),
    delayMs: 1000,
  })
})

afterEach(() => {
  service.dispose()
  vi.useRealTimers()
})

describe('session service', () => {
  it('saves once per delay, with the state current when the timer fires', async () => {
    service.schedule()
    open = [windowWith('https://a.example/', 'https://b.example/')]
    service.schedule()
    service.schedule()
    expect(saves).toBe(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(saves).toBe(1)
    await expect(repository.load()).resolves.toEqual(open)
  })

  it('does not write an unchanged session again', async () => {
    await service.flush()
    service.schedule()
    await vi.advanceTimersByTimeAsync(1000)
    await service.flush()
    expect(saves).toBe(1)
  })

  it('restores only when the user chose to', async () => {
    await service.flush()
    await expect(service.restorable()).resolves.toEqual(open)
    await settings.set('startup.behavior', 'new-tab')
    await expect(service.restorable()).resolves.toEqual([])
  })

  it('deletes the saved session and stops saving when restore is turned off', async () => {
    await service.flush()
    await settings.set('startup.behavior', 'new-tab')
    await expect(repository.load()).resolves.toEqual([])
    service.schedule()
    await vi.advanceTimersByTimeAsync(5000)
    await service.flush()
    expect(saves).toBe(1)
    // Turning it back on saves the open tabs again.
    await settings.set('startup.behavior', 'restore')
    await vi.advanceTimersByTimeAsync(1000)
    await expect(repository.load()).resolves.toEqual(open)
  })

  it('saves synchronously when frozen, then ignores the windows tearing down', async () => {
    void service.freeze()
    // Written before freeze() returned control (node:sqlite is synchronous).
    expect(saves).toBe(1)
    open = []
    service.schedule()
    await vi.advanceTimersByTimeAsync(5000)
    await service.flush()
    expect(saves).toBe(1)
    await expect(repository.load()).resolves.toEqual([windowWith('https://a.example/')])

    service.resume()
    open = [windowWith('https://c.example/')]
    service.schedule()
    await vi.advanceTimersByTimeAsync(1000)
    await expect(repository.load()).resolves.toEqual(open)
  })

  it('logs a failed write without rejecting', async () => {
    const log = testLogger()
    const failing = createSessionService({
      repository: { ...repository, save: () => Promise.reject(new Error('disk full')) },
      settings,
      collect: () => open,
      log,
    })
    await expect(failing.flush()).resolves.toBeUndefined()
    expect(log.error).toHaveBeenCalledWith('could not save the session', expect.anything())
    failing.dispose()
  })
})

describe('sessionSignature', () => {
  const tab: TabState = {
    id: 1,
    url: 'https://a.example/',
    title: 'A',
    favicon: null,
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
    isCrashed: false,
    isAudible: false,
    isMuted: false,
    isPinned: false,
    groupId: null,
    isDiscarded: false,
    error: null,
    externalRequest: null,
    zoomPercent: 100,
    permissionRequest: null,
    find: null,
    authRequest: null,
    isBookmarked: false,
  }
  const signature = (
    changes: Partial<TabState>,
    activeTabId = 1,
    groups: TabsSnapshot['groups'] = [],
  ) => sessionSignature({ tabs: [{ ...tab, ...changes }], activeTabId, groups })

  it('ignores loading, icons, audio and discarding', () => {
    expect(
      signature({
        isLoading: true,
        favicon: 'data:x',
        isAudible: true,
        isMuted: true,
        isDiscarded: true,
      }),
    ).toBe(signature({}))
  })

  it('changes with the URL, title, history position and active tab', () => {
    const base = signature({})
    for (const changed of [
      signature({ url: 'https://b.example/' }),
      signature({ title: 'B' }),
      signature({ canGoBack: true }),
      signature({ canGoForward: true }),
      signature({ isPinned: true }),
      signature({ groupId: 4 }),
      signature({ groupId: 4 }, 1, [{ id: 4, name: 'G', color: 'red', collapsed: false }]),
      signature({ groupId: 4 }, 1, [{ id: 4, name: 'G', color: 'red', collapsed: true }]),
      signature({}, 2),
    ]) {
      expect(changed).not.toBe(base)
    }
  })
})
