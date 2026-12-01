import type { PermissionDecision, SitePermission, SitePermissionEntry } from '@shared/permissions'
import type { Logger } from '../logging'
import type { SitePermissionRepository } from '../storage/site-permission-repository'

/**
 * The user's answers to permission prompts, per top-level origin (D-032). Kept in memory so
 * Electron's synchronous permission check handler can answer at once; writes go to the
 * repository afterwards.
 */
export interface SitePermissionService {
  decision(origin: string, permission: SitePermission): PermissionDecision | undefined
  /** Remembers `decision` for each permission (in effect immediately, stored after). */
  remember(
    origin: string,
    permissions: readonly SitePermission[],
    decision: PermissionDecision,
  ): Promise<void>
  /** Every remembered decision, by origin then permission. */
  list(): SitePermissionEntry[]
  /** Forgets a decision, so the site is asked again; false if there was none. */
  revoke(origin: string, permission: SitePermission): Promise<boolean>
}

const keyOf = (origin: string, permission: SitePermission) => `${permission} ${origin}`

export async function createSitePermissionService(
  repository: SitePermissionRepository,
  log: Logger,
  now: () => number = Date.now,
): Promise<SitePermissionService> {
  const entries = new Map<string, SitePermissionEntry>()
  for (const entry of await repository.all())
    entries.set(keyOf(entry.origin, entry.permission), entry)

  return {
    decision: (origin, permission) => entries.get(keyOf(origin, permission))?.decision,

    async remember(origin, permissions, decision) {
      const at = now()
      for (const permission of permissions) {
        entries.set(keyOf(origin, permission), { origin, permission, decision, updatedAt: at })
      }
      try {
        // Decisions pruned from storage are forgotten here too, so memory, Settings and
        // the profile agree.
        const pruned = await repository.set(origin, permissions, decision, at)
        for (const key of pruned) entries.delete(keyOf(key.origin, key.permission))
      } catch (error) {
        // The answer still applies for this run; it is just not remembered across restarts.
        log.error('could not store a permission decision', { permissions, decision, error })
        throw error
      }
    },

    list: () =>
      [...entries.values()].sort(
        (a, b) => a.origin.localeCompare(b.origin) || a.permission.localeCompare(b.permission),
      ),

    async revoke(origin, permission) {
      const existed = entries.delete(keyOf(origin, permission))
      const removed = await repository.remove(origin, permission)
      return existed || removed
    },
  }
}
