import type { DatabaseSync } from 'node:sqlite'
import {
  SETTINGS,
  defaultSettings,
  isSettingKey,
  type SettingKey,
  type Settings,
} from '@shared/settings/schema'
import type { Logger } from '../logging'

/** A value rejected by its setting's schema. */
export class InvalidSettingError extends Error {
  constructor(readonly key: string) {
    super(`invalid value for setting "${key}"`)
    this.name = 'InvalidSettingError'
  }
}

/**
 * Settings persistence. Promise-based although node:sqlite is synchronous, so the store can
 * move off the main thread later without changing callers (docs/architecture.md).
 */
export interface SettingsRepository {
  /** Every setting; missing, corrupt or invalid values come back as their defaults. */
  getAll(): Promise<Settings>
  /** Validates and stores a value. Throws InvalidSettingError, storing nothing, if invalid. */
  set<K extends SettingKey>(key: K, value: Settings[K]): Promise<Settings[K]>
  /** Removes a stored value, so the key reads as its default. */
  reset(key: SettingKey): Promise<void>
}

export function createSettingsRepository(
  db: DatabaseSync,
  log: Logger,
  now: () => number = Date.now,
): SettingsRepository {
  const selectAll = db.prepare('SELECT key, value FROM settings')
  const upsert = db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  )
  const remove = db.prepare('DELETE FROM settings WHERE key = ?')

  return {
    getAll() {
      const settings: Record<string, unknown> = defaultSettings()
      for (const row of selectAll.all() as { key: string; value: string }[]) {
        if (!isSettingKey(row.key)) {
          log.debug('ignoring unknown setting', { key: row.key })
          continue
        }
        const parsed = parseStored(row.key, row.value)
        if (parsed.ok) {
          settings[row.key] = parsed.value
        } else {
          // The value itself is not logged: settings never hold secrets, but keep logs lean.
          log.warn('invalid stored setting; using its default', {
            key: row.key,
            reason: parsed.reason,
          })
        }
      }
      return Promise.resolve(settings as Settings)
    },

    set(key, value) {
      // Keys are typed, but arrive from IPC at runtime: never index SETTINGS with '__proto__'.
      if (!isSettingKey(key)) return Promise.reject(new InvalidSettingError(String(key)))
      const result = SETTINGS[key].schema.safeParse(value)
      if (!result.success) return Promise.reject(new InvalidSettingError(key))
      upsert.run(key, JSON.stringify(result.data), now())
      return Promise.resolve(result.data as Settings[typeof key])
    },

    reset(key) {
      if (!isSettingKey(key)) return Promise.reject(new InvalidSettingError(String(key)))
      remove.run(key)
      return Promise.resolve()
    },
  }
}

function parseStored(
  key: SettingKey,
  stored: string,
): { ok: true; value: unknown } | { ok: false; reason: string } {
  let json: unknown
  try {
    json = JSON.parse(stored)
  } catch {
    return { ok: false, reason: 'not valid JSON' }
  }
  const result = SETTINGS[key].schema.safeParse(json)
  if (result.success) return { ok: true, value: result.data }
  const issue = result.error.issues[0]
  return {
    ok: false,
    reason:
      issue === undefined ? 'invalid' : `${issue.path.join('.') || 'value'}: ${issue.message}`,
  }
}
