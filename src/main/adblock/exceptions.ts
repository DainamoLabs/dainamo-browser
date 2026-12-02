import { isAdblockSite } from '@shared/adblock'
import type { AdblockException } from '@shared/ipc/contract'
import type { Logger } from '../logging'
import type { AdblockExceptionRepository } from '../storage/adblock-exception-repository'

/**
 * Sites where blocking is off because the user allowed them (D-097). Kept in memory so every
 * request can ask at once; the profile's list is stored after.
 */
export interface AdblockExceptions {
  isAllowed(site: string): boolean
  /** Allows or blocks a site again (in effect at once; stored after). */
  setAllowed(site: string, allowed: boolean): Promise<void>
  /** Every allowed site, by name. */
  list(): AdblockException[]
  /** `listener` hears each site allowed or blocked again. Returns the function removing it. */
  onChange(listener: (site: string, allowed: boolean) => void): () => void
}

function listeners() {
  const set = new Set<(site: string, allowed: boolean) => void>()
  return {
    notify: (site: string, allowed: boolean) => {
      for (const listener of [...set]) listener(site, allowed)
    },
    add: (listener: (site: string, allowed: boolean) => void) => {
      set.add(listener)
      return () => {
        set.delete(listener)
      }
    },
    clear: () => {
      set.clear()
    },
  }
}

/** The profile's exceptions (regular windows; read by private ones). */
export async function createAdblockExceptions(
  repository: AdblockExceptionRepository,
  log: Logger,
  now: () => number = Date.now,
): Promise<AdblockExceptions> {
  const sites = new Map<string, number>()
  for (const entry of await repository.all()) {
    if (isAdblockSite(entry.site)) sites.set(entry.site, entry.addedAt)
  }
  const changes = listeners()

  return {
    isAllowed: (site) => sites.has(site),

    async setAllowed(site, allowed) {
      if (!isAdblockSite(site) || sites.has(site) === allowed) return
      const at = now()
      if (allowed) sites.set(site, at)
      else sites.delete(site)
      changes.notify(site, allowed)
      try {
        if (allowed) {
          for (const gone of await repository.add(site, at)) {
            if (sites.delete(gone)) changes.notify(gone, false)
          }
        } else {
          await repository.remove(site)
        }
      } catch (error) {
        // The change still applies for this run; it is just not kept across restarts.
        log.error('could not store an ad blocking exception', { allowed, error })
        throw error
      }
    },

    list: () =>
      [...sites]
        .map(([site, addedAt]) => ({ site, addedAt }))
        .sort((a, b) => a.site.localeCompare(b.site)),

    onChange: changes.add,
  }
}

/**
 * A private browsing session's exceptions (D-097): the profile's, with what private windows
 * change kept in memory only, never written to the profile, and gone with the session.
 */
export function createPrivateAdblockExceptions(
  profile: Pick<AdblockExceptions, 'isAllowed' | 'onChange'>,
): AdblockExceptions & { dispose(): void } {
  /** Site → allowed, for sites changed in private windows. */
  const overrides = new Map<string, boolean>()
  const changes = listeners()
  // A change in the profile shows in private windows unless they decided for that site.
  const stop = profile.onChange((site, allowed) => {
    if (!overrides.has(site)) changes.notify(site, allowed)
  })
  const isAllowed = (site: string) => overrides.get(site) ?? profile.isAllowed(site)

  return {
    isAllowed,
    setAllowed(site, allowed) {
      if (!isAdblockSite(site) || isAllowed(site) === allowed) return Promise.resolve()
      overrides.set(site, allowed)
      changes.notify(site, allowed)
      return Promise.resolve()
    },
    // Settings lists the profile's sites; private windows have no Settings page (D-050).
    list: () => [],
    onChange: changes.add,
    dispose() {
      stop()
      changes.clear()
      overrides.clear()
    },
  }
}

/**
 * What private tabs and requests use when no private session's exceptions exist (it should
 * not happen): nothing is allowed and nothing can be changed, so a private window never
 * falls back to, or writes into, the profile's list (D-097).
 */
export const NO_PRIVATE_EXCEPTIONS: AdblockExceptions = Object.freeze({
  isAllowed: () => false,
  setAllowed: () => Promise.reject(new Error('no private browsing session is running')),
  list: () => [],
  onChange: () => () => undefined,
})

/** The exceptions a regular or private tab uses (D-097). */
export function exceptionsFor(
  isPrivate: boolean,
  privateSession: AdblockExceptions | null,
  profile: AdblockExceptions,
): AdblockExceptions {
  if (!isPrivate) return profile
  return privateSession ?? NO_PRIVATE_EXCEPTIONS
}
