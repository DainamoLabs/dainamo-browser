import type { DatabaseSync } from 'node:sqlite'
import { settled } from './transaction'

/** A provider the user allowed to receive page text (or tab lists) without asking. */
export interface AiPageConsentRow {
  readonly providerId: string
  /** The provider's endpoint origin when the user allowed it. */
  readonly origin: string
}

/**
 * "Don't ask again" choices, one row per provider: for page text (P2-3, D-122) or for lists
 * of tab titles and addresses (P3-4, D-152). Rows go with their provider (foreign key).
 * Promise-based although node:sqlite is sync.
 */
export interface AiPageConsentRepository {
  all(): Promise<AiPageConsentRow[]>
  /** Allows `providerId` at `origin` (replacing an earlier row). False if no such provider. */
  allow(providerId: string, origin: string, at: number): Promise<boolean>
  /** False if the provider had no row. */
  remove(providerId: string): Promise<boolean>
}

/** The tables holding such choices (a fixed list: the name goes into the SQL). */
export type AiConsentTable = 'ai_page_consents' | 'ai_tab_list_consents'

export function createAiConsentRepository(
  db: DatabaseSync,
  table: AiConsentTable,
): AiPageConsentRepository {
  const selectAll = db.prepare(`SELECT provider_id, origin FROM ${table} ORDER BY provider_id`)
  // Only for a provider that exists (the foreign key would throw otherwise).
  const upsert = db.prepare(
    `INSERT INTO ${table} (provider_id, origin, created_at)
     SELECT id, ?, ? FROM ai_providers WHERE id = ?
     ON CONFLICT (provider_id) DO UPDATE SET origin = excluded.origin, created_at = excluded.created_at`,
  )
  const deleteOne = db.prepare(`DELETE FROM ${table} WHERE provider_id = ?`)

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

/** "Don't ask again" for page text (P2-3, D-122). */
export function createAiPageConsentRepository(db: DatabaseSync): AiPageConsentRepository {
  return createAiConsentRepository(db, 'ai_page_consents')
}

/** "Don't ask again" for tab titles and addresses (P3-4, D-152). */
export function createAiTabListConsentRepository(db: DatabaseSync): AiPageConsentRepository {
  return createAiConsentRepository(db, 'ai_tab_list_consents')
}
