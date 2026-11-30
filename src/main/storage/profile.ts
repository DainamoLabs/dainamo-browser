import { join } from 'node:path'
import { createSettingsService, type SettingsService } from '../services/settings'
import type { Logger } from '../logging'
import { openDatabase } from './database'
import { FAVICON_STORE_LIMITS, createFaviconStore, type FaviconStore } from './favicon-store'
import { MIGRATIONS } from './migrations'
import { createSettingsRepository } from './settings-repository'

export interface ProfileStorage {
  readonly settings: SettingsService
  readonly favicons: FaviconStore
  close(): void
}

export function profileDatabasePath(userDataDir: string): string {
  return join(userDataDir, 'profile', 'dainamo.db')
}

/**
 * Opens `<userData>/profile/dainamo.db` and the services built on it. Throws
 * DatabaseTooNewError for a profile written by a newer Dainamo (the caller tells the user).
 * Loading settings and pruning favicons read most of the file, so they run inside
 * openDatabase's corruption recovery.
 */
export function openProfileStorage(userDataDir: string, log: Logger): Promise<ProfileStorage> {
  return openDatabase(
    { path: profileDatabasePath(userDataDir), migrations: MIGRATIONS, log },
    async (db) => {
      const settings = await createSettingsService(createSettingsRepository(db, log), log)
      const favicons = createFaviconStore(db)
      const pruned = await favicons.prune(FAVICON_STORE_LIMITS)
      if (pruned.pages > 0 || pruned.icons > 0) log.info('pruned favicons', pruned)
      return {
        settings,
        favicons,
        close: () => {
          if (db.isOpen) db.close()
        },
      }
    },
  )
}
