import { describe, expect, it, vi } from 'vitest'
import type { DownloadManager } from '../downloads/download-manager'
import type { FaviconLoader } from '../tabs/favicon-loader'
import { testLogger } from '../storage/testing'
import {
  clearPrivateSession,
  createMemoryPermissions,
  createPrivateBrowsing,
  privatePartition,
  type ClearableSession,
} from './private-browsing'

const fakeSession = () => {
  const cleared: string[] = []
  const step = (name: string) =>
    vi.fn(() => {
      cleared.push(name)
      return Promise.resolve()
    })
  const session: ClearableSession = {
    clearData: step('data'),
    clearStorageData: step('storage'),
    clearCache: step('cache'),
    clearCodeCaches: step('code'),
    clearAuthCache: step('auth'),
    clearHostResolverCache: step('dns'),
  }
  return { session, cleared }
}

const setup = () => {
  const sessions = new Map<string, ReturnType<typeof fakeSession>>()
  const removed: string[] = []
  const downloads: { dispose: ReturnType<typeof vi.fn> }[] = []
  const browsing = createPrivateBrowsing({
    sessionOf: (partition) => {
      let fake = sessions.get(partition)
      if (fake === undefined) {
        fake = fakeSession()
        sessions.set(partition, fake)
      }
      return fake.session
    },
    setup: (partition) => () => {
      removed.push(partition)
    },
    createFavicons: (): FaviconLoader => ({
      load: () => Promise.resolve(null),
      storedIcon: () => Promise.resolve(null),
    }),
    createDownloads: () => {
      const manager = { dispose: vi.fn(() => Promise.resolve()) }
      downloads.push(manager)
      return manager as unknown as DownloadManager
    },
    log: testLogger(),
  })
  return { browsing, sessions, removed, downloads }
}

describe('createPrivateBrowsing', () => {
  it('shares one session between private windows open at the same time', () => {
    const { browsing } = setup()
    const first = browsing.open(1)
    const second = browsing.open(2)
    expect(second).toBe(first)
    expect(first.partition).toBe(privatePartition(1))
    expect(first.partition.startsWith('persist:')).toBe(false)
    expect(browsing.current).toBe(first)
  })

  it('ends the session when the last private window closes: downloads, handlers, data', async () => {
    const { browsing, sessions, removed, downloads } = setup()
    const first = browsing.open(1)
    browsing.open(2)
    await browsing.close(1)
    expect(browsing.current).toBe(first)
    expect(removed).toEqual([])
    await browsing.close(2)
    expect(browsing.current).toBeNull()
    expect(downloads[0]?.dispose).toHaveBeenCalledTimes(1)
    expect(removed).toEqual([first.partition])
    expect(sessions.get(first.partition)?.cleared.sort()).toEqual(
      ['auth', 'cache', 'code', 'data', 'dns', 'storage'].sort(),
    )
    // Closing an unknown or already closed window changes nothing.
    await browsing.close(2)
    expect(removed).toHaveLength(1)
  })

  it('starts the next private window in a fresh partition, with nothing carried over', async () => {
    const { browsing } = setup()
    const first = browsing.open(1)
    first.closedTabs.push({
      entries: [{ url: 'https://a.test/', title: 'A' }],
      index: 0,
      title: 'A',
      position: 0,
    })
    await first.permissions.remember('https://a.test', ['notifications'], 'allow')
    await browsing.close(1)
    const next = browsing.open(3)
    expect(next.partition).toBe(privatePartition(2))
    expect(next.closedTabs.size).toBe(0)
    expect(next.permissions.decision('https://a.test', 'notifications')).toBeUndefined()
    // Its own favicon loader: nothing the previous session's icons remembered.
    expect(next.favicons).not.toBe(first.favicons)
    expect(browsing.open(4).favicons).toBe(next.favicons)
  })

  it('ends the running session at quit', async () => {
    const { browsing, removed } = setup()
    browsing.open(1)
    await browsing.dispose()
    expect(removed).toEqual([privatePartition(1)])
    expect(browsing.current).toBeNull()
  })
})

describe('createMemoryPermissions', () => {
  it('remembers decisions per origin and permission', async () => {
    const permissions = createMemoryPermissions()
    await permissions.remember('https://a.test', ['camera', 'microphone'], 'block')
    expect(permissions.decision('https://a.test', 'camera')).toBe('block')
    expect(permissions.decision('https://a.test', 'notifications')).toBeUndefined()
    expect(permissions.decision('https://b.test', 'camera')).toBeUndefined()
  })
})

describe('clearPrivateSession', () => {
  it('runs every step even when one fails', async () => {
    const { session, cleared } = fakeSession()
    vi.mocked(session.clearCache).mockRejectedValueOnce(new Error('busy'))
    const log = testLogger()
    await clearPrivateSession(session, log)
    expect(cleared).toHaveLength(5)
    expect(log.error).toHaveBeenCalledWith('could not clear private browsing data', {
      step: 'cache',
      error: expect.any(Error) as unknown,
    })
  })
})
