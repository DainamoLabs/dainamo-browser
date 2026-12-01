import type { Session } from 'electron'
import type { PermissionDecision, SitePermission } from '@shared/permissions'
import type { DownloadManager } from '../downloads/download-manager'
import type { Logger } from '../logging'
import type { SitePermissionService } from '../services/site-permissions'
import { createClosedTabStack, type ClosedTabStack } from '../tabs/closed-tabs'
import type { FaviconLoader } from '../tabs/favicon-loader'

/**
 * Private windows' partitions (D-049): in memory (no `persist:` prefix), one per private
 * browsing session.
 */
export const PRIVATE_PARTITION_PREFIX = 'dainamo-private-'

export function privatePartition(generation: number): string {
  return `${PRIVATE_PARTITION_PREFIX}${String(generation)}`
}

/** What clearing a private session uses of it (Electron's `Session`). */
export type ClearableSession = Pick<
  Session,
  | 'clearData'
  | 'clearStorageData'
  | 'clearCache'
  | 'clearAuthCache'
  | 'clearCodeCaches'
  | 'clearHostResolverCache'
>

/** Site permission decisions made in private windows: in memory only (D-051). */
export type PrivatePermissions = Pick<SitePermissionService, 'decision' | 'remember'>

/**
 * One private browsing session (D-049): what every private window open at the same time
 * shares, from the first one opening to the last one closing. Nothing of it is on disk.
 */
export interface PrivateBrowsingSession {
  readonly generation: number
  /** The in-memory session partition of its tabs. */
  readonly partition: string
  /** "Reopen closed tab" in private windows: never mixed with the regular windows' stack. */
  readonly closedTabs: ClosedTabStack
  /** Its downloads, listed in memory (the files are the user's). */
  readonly downloads: DownloadManager
  readonly permissions: PrivatePermissions
  /**
   * Its favicon loader: in memory only, never reading or writing the profile's icon store
   * (a stored icon would link the private visit to the regular profile), dropped with it.
   */
  readonly favicons: FaviconLoader
}

export interface PrivateBrowsingDeps {
  /** Electron's session for a partition (`session.fromPartition`). */
  readonly sessionOf: (partition: string) => ClearableSession
  /**
   * Installs everything a tabs' session needs on the partition (`setupBrowsingSession`, the
   * same function as for the regular session). Returns the function removing it.
   */
  readonly setup: (
    partition: string,
    parts: Pick<PrivateBrowsingSession, 'downloads' | 'permissions'>,
  ) => () => void
  /** A download manager with an in-memory list. */
  readonly createDownloads: () => DownloadManager
  /** A favicon loader without a store. */
  readonly createFavicons: () => FaviconLoader
  readonly log: Logger
}

export interface PrivateBrowsing {
  /** The current private session, started for window `windowId` if none is running. */
  open(windowId: number): PrivateBrowsingSession
  /**
   * Private window `windowId` closed. When it was the last one, the session ends: its
   * downloads in progress are cancelled, its handlers removed and its data cleared.
   */
  close(windowId: number): Promise<void>
  /** The running private session, if a private window is open. */
  readonly current: PrivateBrowsingSession | null
  /** Ends the running session (the app quits). */
  dispose(): Promise<void>
}

/** Permission decisions kept for one private session, as the persistent service keys them. */
export function createMemoryPermissions(): PrivatePermissions {
  const decisions = new Map<string, PermissionDecision>()
  const keyOf = (origin: string, permission: SitePermission) => `${permission} ${origin}`
  return {
    decision: (origin, permission) => decisions.get(keyOf(origin, permission)),
    remember(origin, permissions, decision) {
      for (const permission of permissions) decisions.set(keyOf(origin, permission), decision)
      return Promise.resolve()
    },
  }
}

/**
 * Clears everything Chromium keeps for a session: cookies, storage, caches, HTTP auth
 * credentials and the host resolver cache. Failures are logged, the other steps still run.
 */
export async function clearPrivateSession(target: ClearableSession, log: Logger): Promise<void> {
  const steps: readonly [string, () => Promise<void>][] = [
    ['data', () => target.clearData()],
    ['storage', () => target.clearStorageData()],
    ['cache', () => target.clearCache()],
    ['code caches', () => target.clearCodeCaches({})],
    ['auth cache', () => target.clearAuthCache()],
    ['host resolver cache', () => target.clearHostResolverCache()],
  ]
  const results = await Promise.allSettled(steps.map(([, run]) => run()))
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      const error: unknown = result.reason
      log.error('could not clear private browsing data', { step: steps[index]?.[0], error })
    }
  })
}

interface Running extends PrivateBrowsingSession {
  readonly windows: Set<number>
  readonly removeSetup: () => void
}

/**
 * Private browsing sessions (docs/architecture.md, "Private windows"). Each one gets a fresh
 * in-memory partition: Chromium keeps some per-session state Electron cannot clear (zoom
 * levels per host, HSTS entries), so a partition is never reused once its last window closed.
 */
export function createPrivateBrowsing(deps: PrivateBrowsingDeps): PrivateBrowsing {
  const { log } = deps
  let current: Running | null = null
  let generation = 0

  const end = async (ending: Running): Promise<void> => {
    try {
      // Cancels downloads in progress and deletes their partial files.
      await ending.downloads.dispose()
    } catch (error) {
      log.error('could not stop private downloads', { error })
    }
    ending.removeSetup()
    await clearPrivateSession(deps.sessionOf(ending.partition), log)
    log.info('private browsing session ended', { generation: ending.generation })
  }

  return {
    open(windowId) {
      if (current === null) {
        generation += 1
        const partition = privatePartition(generation)
        const downloads = deps.createDownloads()
        const permissions = createMemoryPermissions()
        const removeSetup = deps.setup(partition, { downloads, permissions })
        current = {
          generation,
          partition,
          closedTabs: createClosedTabStack(),
          downloads,
          permissions,
          favicons: deps.createFavicons(),
          windows: new Set(),
          removeSetup,
        }
        log.info('private browsing session started', { generation })
      }
      current.windows.add(windowId)
      return current
    },

    async close(windowId) {
      const running = current
      if (running === null || !running.windows.delete(windowId) || running.windows.size > 0) return
      // A private window opened from here on starts a new session.
      current = null
      await end(running)
    },

    get current() {
      return current
    },

    async dispose() {
      const running = current
      current = null
      if (running !== null) await end(running)
    },
  }
}
