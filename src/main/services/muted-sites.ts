import type { MutedSite } from '@shared/ipc/contract'
import { originOf } from '@shared/url-origin'
import type { Logger } from '../logging'
import type { MutedSiteRepository } from '../storage/muted-site-repository'

/**
 * The origin a page's sound is muted by (D-067): http(s) pages only. Internal pages, data:
 * and the like are never muted by site.
 */
export function muteOriginOf(url: string): string | null {
  if (!/^https?:\/\//i.test(url)) return null
  return originOf(url)
}

/** Whether `origin` is exactly an http(s) origin, as `muteOriginOf` makes them. */
export function isMuteOrigin(origin: string): boolean {
  return origin.length <= 300 && muteOriginOf(origin) === origin
}

/**
 * Sites whose tabs are muted (D-067). Kept in memory so a tab's commit can ask at once;
 * the profile's list is stored after.
 */
export interface MutedSites {
  isMuted(origin: string): boolean
  /** Mutes or unmutes a site (in effect at once; stored after). */
  setMuted(origin: string, muted: boolean): Promise<void>
  /** Every muted site, by origin. */
  list(): MutedSite[]
  /** `listener` hears each site muted or unmuted. Returns the function removing it. */
  onChange(listener: (origin: string, muted: boolean) => void): () => void
}

/** The profile's muted sites (regular windows; read by private ones). */
export async function createMutedSites(
  repository: MutedSiteRepository,
  log: Logger,
  now: () => number = Date.now,
): Promise<MutedSites> {
  const sites = new Map<string, number>()
  for (const site of await repository.all()) {
    if (isMuteOrigin(site.origin)) sites.set(site.origin, site.mutedAt)
  }
  const listeners = new Set<(origin: string, muted: boolean) => void>()
  const notify = (origin: string, muted: boolean) => {
    for (const listener of [...listeners]) listener(origin, muted)
  }

  return {
    isMuted: (origin) => sites.has(origin),

    async setMuted(origin, muted) {
      if (!isMuteOrigin(origin) || sites.has(origin) === muted) return
      if (muted) sites.set(origin, now())
      else sites.delete(origin)
      notify(origin, muted)
      try {
        if (muted) {
          const pruned = await repository.add(origin, sites.get(origin) ?? now())
          for (const gone of pruned) {
            if (sites.delete(gone)) notify(gone, false)
          }
        } else {
          await repository.remove(origin)
        }
      } catch (error) {
        // The change still applies for this run; it is just not kept across restarts.
        log.error('could not store a muted site', { muted, error })
        throw error
      }
    },

    list: () =>
      [...sites]
        .map(([origin, mutedAt]) => ({ origin, mutedAt }))
        .sort((a, b) => a.origin.localeCompare(b.origin)),

    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/**
 * A private browsing session's view of muted sites (D-067): the profile's list, with what
 * private windows change kept in memory only, never written to the profile.
 */
export function createPrivateMutedSites(
  profile: Pick<MutedSites, 'isMuted' | 'onChange'>,
): MutedSites & { dispose(): void } {
  /** Origin → muted, for sites changed in private windows. */
  const overrides = new Map<string, boolean>()
  const listeners = new Set<(origin: string, muted: boolean) => void>()
  const notify = (origin: string, muted: boolean) => {
    for (const listener of [...listeners]) listener(origin, muted)
  }
  // A change in the profile shows in private windows unless they decided for that site.
  const stop = profile.onChange((origin, muted) => {
    if (!overrides.has(origin)) notify(origin, muted)
  })
  const isMuted = (origin: string) => overrides.get(origin) ?? profile.isMuted(origin)

  return {
    isMuted,
    setMuted(origin, muted) {
      if (!isMuteOrigin(origin) || isMuted(origin) === muted) return Promise.resolve()
      overrides.set(origin, muted)
      notify(origin, muted)
      return Promise.resolve()
    },
    // Settings lists the profile's sites; private windows have no Settings page (D-050).
    list: () => [],
    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispose() {
      stop()
      listeners.clear()
      overrides.clear()
    },
  }
}
