import { SETTINGS, type SettingKey, type Settings } from '@shared/settings/schema'
import type { Logger } from '../logging'
import type { SettingsRepository } from '../storage/settings-repository'

export type SettingsListener = (key: SettingKey, settings: Settings) => void

/**
 * The settings in effect. Loaded once at startup and kept in memory so hot paths (the
 * address bar's search template) read them synchronously; writes go to the repository first.
 */
export interface SettingsService {
  current(): Settings
  get<K extends SettingKey>(key: K): Settings[K]
  set<K extends SettingKey>(key: K, value: Settings[K]): Promise<void>
  reset(key: SettingKey): Promise<void>
  onChange(listener: SettingsListener): () => void
}

export async function createSettingsService(
  repository: SettingsRepository,
  log: Logger,
): Promise<SettingsService> {
  let settings: Settings = deepFreeze(await repository.getAll())
  const listeners = new Set<SettingsListener>()

  const changed = (key: SettingKey, next: Settings) => {
    // Frozen, so a listener can't change the settings every other reader sees.
    settings = deepFreeze(next)
    for (const listener of listeners) {
      try {
        listener(key, next)
      } catch (error) {
        log.error('settings listener failed', { key, error })
      }
    }
  }

  return {
    current: () => settings,
    get: (key) => settings[key],
    async set(key, value) {
      const stored = await repository.set(key, value)
      changed(key, { ...settings, [key]: stored })
    },
    async reset(key) {
      await repository.reset(key)
      changed(key, { ...settings, [key]: structuredClone(SETTINGS[key].default) })
    },
    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}
