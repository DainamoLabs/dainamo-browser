import type { DatabaseSync } from 'node:sqlite'
import { settled } from './transaction'

/** A provider the user allowed to receive page text without asking (D-122). */
export interface AiPageConsentRow {
  readonly providerId: string
  /** The provider's endpoint origin when the user allowed it. */
  readonly origin: string
}

/**
 * "Don't ask again" for page text (P2-3, D-122), one row per provider. Rows go with their
 * provider (foreign key). Promise-based although node:sqlite is sync.
 */
export interface AiPageConsentRepository {
  all(): Promise<AiPageConsentRow[]>
  /** Allows `providerId` at `origin` (replacing an earlier row). False if no such provider. */
  allow(providerId: string, origin: string, at: number): Promise<boolean>
  /** False if the provider had no row. */
  remove(providerId: string): Promise<boolean>
}

export function createAiPageConsentRepository(db: DatabaseSync): AiPageConsentRepository {
  const selectAll = db.prepare(
    'SELECT provider_id, origin FROM ai_page_consents ORDER BY provider_id',
  )
  // Only for a provider that exists (the foreign key would throw otherwise).
  const upsert = db.prepare(
    `INSERT INTO ai_page_consents (provider_id, origin, created_at)
     SELECT id, ?, ? FROM ai_providers WHERE id = ?
     ON CONFLICT (provider_id) DO UPDATE SET origin = excluded.origin, created_at = excluded.created_at`,
  )
  const deleteOne = db.prepare('DELETE FROM ai_page_consents WHERE provider_id = ?')

  return {
    all: () =>
      settled(() =>
        selectAll.all().flatMap((row) => {
          const { provider_id: providerId, origin } = row
          return typeof providerId === 'string' && typeof origin === 'string'
            ? [{ providerId, origin }]
            : []
        }),
      ),
    allow: (providerId, origin, at) =>
      settled(() => Number(upsert.run(origin, at, providerId).changes) > 0),
    remove: (providerId) => settled(() => Number(deleteOne.run(providerId).changes) > 0),
  }
}
