import type { ProviderLocation } from '@core/ai/types'
import type { Logger } from '../../logging'
import type { AiPageConsentRepository } from '../../storage/ai-page-consent-repository'

/**
 * Asking before page text leaves the computer (P2-3, D-122). Page text or a selection sent to
 * a remote provider (anything but this device: the local network counts as remote, D-110)
 * needs the user's confirmation naming the provider, until they choose "Don't ask again for
 * <provider>". That choice is stored per provider and bound to the provider's origin, so a
 * provider moved elsewhere asks again. Private windows always ask and never store it. Local
 * models never ask.
 */
export function needsPageConfirmation(options: {
  readonly location: ProviderLocation
  readonly isPrivate: boolean
  /** The user chose "Don't ask again" for this provider (at its current origin). */
  readonly consented: boolean
}): boolean {
  if (options.location === 'local') return false
  return options.isPrivate || !options.consented
}

/** The stored "Don't ask again" choices, kept in memory for synchronous checks. */
export interface PageConsentStore {
  /** Whether the provider, at `origin`, may receive page text without asking. */
  has(providerId: string, origin: string | null): boolean
  /** Stores the choice. False if it could not be (an unknown provider, a database error). */
  allow(providerId: string, origin: string): Promise<boolean>
  /** "Ask again": forgets the choice. */
  forget(providerId: string): Promise<void>
  /**
   * Drops every choice whose provider is gone or now has another endpoint origin
   * (`providers`: each provider's current origin), in memory at once and in the profile.
   */
  retain(providers: ReadonlyMap<string, string | null>): void
  /** The providers with a stored choice, and the origin each was given for. */
  entries(): ReadonlyMap<string, string>
  /** Fires after a choice is stored or forgotten. Returns an unsubscribe. */
  onChange(listener: () => void): () => void
}

export async function createPageConsentStore(deps: {
  readonly repository: AiPageConsentRepository
  readonly now: () => number
  readonly log: Logger
  /** What the choices are about, for the log (default: page text; P3-4 also stores tab lists). */
  readonly subject?: string
}): Promise<PageConsentStore> {
  const { repository, log } = deps
  const subject = deps.subject ?? 'page text'
  const allowed = new Map<string, string>()
  for (const row of await repository.all()) allowed.set(row.providerId, row.origin)
  const listeners = new Set<() => void>()
  const changed = () => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        log.error('a consent listener failed', { subject, error })
      }
    }
  }
  return {
    has: (providerId, origin) => origin !== null && allowed.get(providerId) === origin,
    async allow(providerId, origin) {
      try {
        if (!(await repository.allow(providerId, origin, deps.now()))) return false
      } catch (error) {
        log.error('could not store a choice', { subject, error })
        return false
      }
      allowed.set(providerId, origin)
      log.info('may go to a provider without asking', { subject, provider: providerId })
      changed()
      return true
    },
    async forget(providerId) {
      if (!allowed.has(providerId)) return
      try {
        await repository.remove(providerId)
      } catch (error) {
        log.error('could not forget a choice', { subject, error })
        throw error
      }
      allowed.delete(providerId)
      log.info('asks again before going to a provider', { subject, provider: providerId })
      changed()
    },
    retain(providers) {
      const stale = [...allowed].filter(([id, origin]) => providers.get(id) !== origin)
      if (stale.length === 0) return
      for (const [id] of stale) {
        allowed.delete(id)
        repository.remove(id).catch((error: unknown) => {
          log.error('could not forget a choice of a moved provider', { subject, error })
        })
      }
      log.info('asks again for moved or removed providers', { subject, count: stale.length })
      changed()
    },
    entries: () => allowed,
    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
