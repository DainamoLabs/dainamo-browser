import type { DatabaseSync } from 'node:sqlite'
import {
  PERMISSION_DECISIONS,
  SITE_PERMISSIONS,
  type PermissionDecision,
  type SitePermission,
  type SitePermissionEntry,
} from '@shared/permissions'
import { settled, transaction } from './transaction'

/**
 * Remembered decisions kept at most; the least recently answered go first. Each one takes a
 * user's click, so this only bounds a profile that has answered prompts for years.
 */
export const MAX_SITE_PERMISSIONS = 2000

/** Answers to site permission prompts (D-032). Promise-based although node:sqlite is sync. */
export interface SitePermissionRepository {
  /** Every stored decision; rows with an unknown permission or decision are skipped. */
  all(): Promise<SitePermissionEntry[]>
  /**
   * Stores one decision for each permission of `origin` (replacing earlier ones). Resolves
   * with the decisions pruned to stay within `MAX_SITE_PERMISSIONS`.
   */
  set(
    origin: string,
    permissions: readonly SitePermission[],
    decision: PermissionDecision,
    at: number,
  ): Promise<SitePermissionKey[]>
  /** Forgets a decision; false if there was none. */
  remove(origin: string, permission: SitePermission): Promise<boolean>
}

/** Identifies one stored decision. */
export interface SitePermissionKey {
  readonly origin: string
  readonly permission: SitePermission
}

const isPermission = (value: unknown): value is SitePermission =>
  (SITE_PERMISSIONS as readonly unknown[]).includes(value)
const isDecision = (value: unknown): value is PermissionDecision =>
  (PERMISSION_DECISIONS as readonly unknown[]).includes(value)

export function createSitePermissionRepository(db: DatabaseSync): SitePermissionRepository {
  const selectAll = db.prepare(
    'SELECT origin, permission, decision, updated_at FROM site_permissions ORDER BY origin, permission',
  )
  const upsert = db.prepare(
    `INSERT INTO site_permissions (origin, permission, decision, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (origin, permission) DO UPDATE SET decision = excluded.decision,
       updated_at = excluded.updated_at`,
  )
  const prune = db.prepare(
    `DELETE FROM site_permissions WHERE (origin, permission) NOT IN (
       SELECT origin, permission FROM site_permissions ORDER BY updated_at DESC LIMIT ?)
     RETURNING origin, permission`,
  )
  const deleteOne = db.prepare('DELETE FROM site_permissions WHERE origin = ? AND permission = ?')

  return {
    all: () =>
      settled(() =>
        selectAll.all().flatMap((row) => {
          const { origin, permission, decision, updated_at: updatedAt } = row
          if (typeof origin !== 'string' || !isPermission(permission) || !isDecision(decision)) {
            return []
          }
          return [{ origin, permission, decision, updatedAt: Number(updatedAt) }]
        }),
      ),
    set: (origin, permissions, decision, at) =>
      settled(() =>
        transaction(db, () => {
          for (const permission of permissions) upsert.run(origin, permission, decision, at)
          return prune.all(MAX_SITE_PERMISSIONS).flatMap((row) => {
            const { origin: prunedOrigin, permission: prunedPermission } = row
            if (typeof prunedOrigin !== 'string' || !isPermission(prunedPermission)) return []
            return [{ origin: prunedOrigin, permission: prunedPermission }]
          })
        }),
      ),
    remove: (origin, permission) =>
      settled(() => Number(deleteOne.run(origin, permission).changes) > 0),
  }
}
