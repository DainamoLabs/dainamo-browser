import type { DatabaseSync } from 'node:sqlite'
import { scrubbing, settled, transaction } from './transaction'

/** A configured model provider as stored (migration 013, D-112). Never its key. */
export interface AiProviderRow {
  readonly id: string
  readonly kind: string
  readonly name: string
  readonly baseUrl: string
  readonly enabled: boolean
  readonly allowPrivateHttp: boolean
  readonly defaultModel: string | null
  readonly isDefault: boolean
  readonly position: number
  readonly createdAt: number
  readonly updatedAt: number
  /** Whether a key is stored, and its hint (last four characters), if any. */
  readonly hasKey: boolean
  readonly keyHint: string | null
}

export interface NewAiProviderRow {
  readonly id: string
  readonly kind: string
  readonly name: string
  readonly baseUrl: string
  readonly allowPrivateHttp: boolean
  readonly at: number
}

export interface AiProviderChanges {
  readonly name?: string
  readonly baseUrl?: string
  readonly enabled?: boolean
  readonly allowPrivateHttp?: boolean
}

/** A stored key: encrypted, and the origin it may be sent to. */
export interface StoredApiKey {
  readonly encrypted: Uint8Array
  readonly origin: string
}

/**
 * Model providers and their API keys (D-112). Promise-based although node:sqlite is sync.
 * Keys are encrypted before they get here; deleting or replacing one scrubs the freed space
 * and the write-ahead log (`scrubbing`, as for logins, D-104).
 */
export interface AiProviderRepository {
  all(): Promise<AiProviderRow[]>
  insert(row: NewAiProviderRow): Promise<void>
  /** Changes a provider; `dropKey` deletes its key in the same write. False if unknown. */
  update(id: string, changes: AiProviderChanges, at: number, dropKey: boolean): Promise<boolean>
  /** Deletes a provider and its key. False if unknown. */
  remove(id: string): Promise<boolean>
  /**
   * Makes one provider's model the default, clearing every other provider's model and
   * default mark in the same write (exactly one default, D-110); null: no default at all.
   * False if the provider is unknown (nothing changes).
   */
  setDefaultModel(
    selection: { readonly id: string; readonly model: string } | null,
    at: number,
  ): Promise<boolean>
  key(id: string): Promise<StoredApiKey | undefined>
  /** Stores (or replaces) a provider's key. False if the provider is unknown. */
  setKey(
    id: string,
    key: { readonly encrypted: Uint8Array; readonly origin: string; readonly hint: string | null },
    at: number,
  ): Promise<boolean>
  /** Deletes a provider's key. False if it had none. */
  clearKey(id: string): Promise<boolean>
}

const SELECT_ALL = `
  SELECT p.id, p.kind, p.name, p.base_url, p.enabled, p.allow_private_http, p.default_model,
         p.is_default, p.position, p.created_at, p.updated_at,
         k.provider_id IS NOT NULL AS has_key, k.key_hint
  FROM ai_providers p LEFT JOIN ai_provider_keys k ON k.provider_id = p.id
  ORDER BY p.position, p.created_at`

function rowOf(row: Record<string, unknown>): AiProviderRow | undefined {
  const { id, kind, name, base_url: baseUrl, default_model: model, key_hint: hint } = row
  if (
    typeof id !== 'string' ||
    typeof kind !== 'string' ||
    typeof name !== 'string' ||
    typeof baseUrl !== 'string'
  ) {
    return undefined
  }
  return {
    id,
    kind,
    name,
    baseUrl,
    enabled: Number(row.enabled) === 1,
    allowPrivateHttp: Number(row.allow_private_http) === 1,
    defaultModel: typeof model === 'string' ? model : null,
    isDefault: Number(row.is_default) === 1,
    position: Number(row.position),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    hasKey: Number(row.has_key) === 1,
    keyHint: typeof hint === 'string' ? hint : null,
  }
}

export function createAiProviderRepository(db: DatabaseSync): AiProviderRepository {
  const selectAll = db.prepare(SELECT_ALL)
  const insertOne = db.prepare(
    `INSERT INTO ai_providers (id, kind, name, base_url, allow_private_http, position, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM ai_providers), ?, ?)`,
  )
  const updateName = db.prepare('UPDATE ai_providers SET name = ?, updated_at = ? WHERE id = ?')
  const updateUrl = db.prepare('UPDATE ai_providers SET base_url = ?, updated_at = ? WHERE id = ?')
  const updateEnabled = db.prepare(
    'UPDATE ai_providers SET enabled = ?, updated_at = ? WHERE id = ?',
  )
  const updatePrivate = db.prepare(
    'UPDATE ai_providers SET allow_private_http = ?, updated_at = ? WHERE id = ?',
  )
  const updateModel = db.prepare(
    'UPDATE ai_providers SET default_model = ?, is_default = 1, updated_at = ? WHERE id = ?',
  )
  const exists = db.prepare('SELECT 1 FROM ai_providers WHERE id = ?')
  const deleteOne = db.prepare('DELETE FROM ai_providers WHERE id = ?')
  const clearDefaults = db.prepare(
    `UPDATE ai_providers SET is_default = 0, default_model = NULL
     WHERE is_default = 1 OR default_model IS NOT NULL`,
  )
  const selectKey = db.prepare(
    'SELECT key_encrypted, key_origin FROM ai_provider_keys WHERE provider_id = ?',
  )
  const upsertKey = db.prepare(
    `INSERT INTO ai_provider_keys (provider_id, key_encrypted, key_origin, key_hint, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (provider_id) DO UPDATE SET key_encrypted = excluded.key_encrypted,
       key_origin = excluded.key_origin, key_hint = excluded.key_hint,
       updated_at = excluded.updated_at`,
  )
  const deleteKey = db.prepare('DELETE FROM ai_provider_keys WHERE provider_id = ?')

  return {
    all: () => settled(() => selectAll.all().flatMap((row) => rowOf(row) ?? [])),
    insert: (row) =>
      settled(() => {
        insertOne.run(
          row.id,
          row.kind,
          row.name,
          row.baseUrl,
          row.allowPrivateHttp ? 1 : 0,
          row.at,
          row.at,
        )
      }),
    update: (id, changes, at, dropKey) =>
      settled(() => {
        const write = () =>
          transaction(db, () => {
            if (exists.get(id) === undefined) return false
            if (changes.name !== undefined) updateName.run(changes.name, at, id)
            if (changes.baseUrl !== undefined) updateUrl.run(changes.baseUrl, at, id)
            if (changes.enabled !== undefined) updateEnabled.run(changes.enabled ? 1 : 0, at, id)
            if (changes.allowPrivateHttp !== undefined) {
              updatePrivate.run(changes.allowPrivateHttp ? 1 : 0, at, id)
            }
            if (dropKey) deleteKey.run(id)
            return true
          })
        return dropKey ? scrubbing(db, write) : write()
      }),
    remove: (id) =>
      settled(() =>
        // The key goes with the provider (ON DELETE CASCADE), scrubbed.
        scrubbing(db, () =>
          transaction(db, () => {
            deleteKey.run(id)
            return Number(deleteOne.run(id).changes) > 0
          }),
        ),
      ),
    setDefaultModel: (selection, at) =>
      settled(() =>
        transaction(db, () => {
          if (selection !== null && exists.get(selection.id) === undefined) return false
          clearDefaults.run()
          if (selection !== null) updateModel.run(selection.model, at, selection.id)
          return true
        }),
      ),
    key: (id) =>
      settled(() => {
        const row = selectKey.get(id)
        const encrypted = row?.key_encrypted
        const origin = row?.key_origin
        return encrypted instanceof Uint8Array && typeof origin === 'string'
          ? { encrypted, origin }
          : undefined
      }),
    setKey: (id, key, at) =>
      settled(() =>
        scrubbing(db, () =>
          transaction(db, () => {
            if (exists.get(id) === undefined) return false
            upsertKey.run(id, key.encrypted, key.origin, key.hint, at)
            return true
          }),
        ),
      ),
    clearKey: (id) => settled(() => scrubbing(db, () => Number(deleteKey.run(id).changes) > 0)),
  }
}
