import type { DatabaseSync } from 'node:sqlite'
import type { MutedSite } from '@shared/ipc/contract'
import { settled, transaction } from './transaction'

/** Muted sites kept at most; the oldest go first. Each one takes a user's click. */
export const MAX_MUTED_SITES = 2000

/** Sites muted from the tab menu (D-067). Promise-based although node:sqlite is sync. */
export interface MutedSiteRepository {
  all(): Promise<MutedSite[]>
  /** Mutes `origin` (again: its time is updated). Resolves with origins pruned to fit. */
  add(origin: string, at: number): Promise<string[]>
  /** False if the site was not muted. */
  remove(origin: string): Promise<boolean>
}

export function createMutedSiteRepository(db: DatabaseSync): MutedSiteRepository {
  const selectAll = db.prepare('SELECT origin, muted_at FROM muted_sites ORDER BY origin')
  const upsert = db.prepare(
    `INSERT INTO muted_sites (origin, muted_at) VALUES (?, ?)
     ON CONFLICT (origin) DO UPDATE SET muted_at = excluded.muted_at`,
  )
  const prune = db.prepare(
    `DELETE FROM muted_sites WHERE origin NOT IN (
       SELECT origin FROM muted_sites ORDER BY muted_at DESC, origin LIMIT ?)
     RETURNING origin`,
  )
  const deleteOne = db.prepare('DELETE FROM muted_sites WHERE origin = ?')

  return {
    all: () =>
      settled(() =>
        selectAll.all().flatMap((row) => {
          const { origin, muted_at: mutedAt } = row
          return typeof origin === 'string' ? [{ origin, mutedAt: Number(mutedAt) }] : []
        }),
      ),
    add: (origin, at) =>
      settled(() =>
        transaction(db, () => {
          upsert.run(origin, at)
          return prune
            .all(MAX_MUTED_SITES)
            .flatMap((row) => (typeof row.origin === 'string' ? [row.origin] : []))
        }),
      ),
    remove: (origin) => settled(() => Number(deleteOne.run(origin).changes) > 0),
  }
}
