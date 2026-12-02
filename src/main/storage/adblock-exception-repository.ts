import type { DatabaseSync } from 'node:sqlite'
import { MAX_ADBLOCK_EXCEPTIONS } from '@shared/adblock'
import type { AdblockException } from '@shared/ipc/contract'
import { settled, transaction } from './transaction'

/**
 * Sites where the user allowed ads and trackers (D-097). Promise-based although node:sqlite
 * is sync.
 */
export interface AdblockExceptionRepository {
  all(): Promise<AdblockException[]>
  /** Adds `site` (again: its time is updated). Resolves with sites pruned to fit the bound. */
  add(site: string, at: number): Promise<string[]>
  /** False if the site had no exception. */
  remove(site: string): Promise<boolean>
}

export function createAdblockExceptionRepository(db: DatabaseSync): AdblockExceptionRepository {
  const selectAll = db.prepare('SELECT site, added_at FROM adblock_exceptions ORDER BY site')
  const upsert = db.prepare(
    `INSERT INTO adblock_exceptions (site, added_at) VALUES (?, ?)
     ON CONFLICT (site) DO UPDATE SET added_at = excluded.added_at`,
  )
  const prune = db.prepare(
    `DELETE FROM adblock_exceptions WHERE site NOT IN (
       SELECT site FROM adblock_exceptions ORDER BY added_at DESC, site LIMIT ?)
     RETURNING site`,
  )
  const deleteOne = db.prepare('DELETE FROM adblock_exceptions WHERE site = ?')

  return {
    all: () =>
      settled(() =>
        selectAll.all().flatMap((row) => {
          const { site, added_at: addedAt } = row
          return typeof site === 'string' ? [{ site, addedAt: Number(addedAt) }] : []
        }),
      ),
    add: (site, at) =>
      settled(() =>
        transaction(db, () => {
          upsert.run(site, at)
          return prune
            .all(MAX_ADBLOCK_EXCEPTIONS)
            .flatMap((row) => (typeof row.site === 'string' ? [row.site] : []))
        }),
      ),
    remove: (site) => settled(() => Number(deleteOne.run(site).changes) > 0),
  }
}
