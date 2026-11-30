import { join } from 'node:path'
import { createBookmarkService, type BookmarkService } from '../services/bookmarks'
import { createHistoryService, type HistoryService } from '../services/history'
import { createSettingsService, type SettingsService } from '../services/settings'
import { createShortcutService, type ShortcutService } from '../services/shortcuts'
import type { Logger } from '../logging'
import { createBookmarkRepository } from './bookmark-repository'
import { openDatabase } from './database'
import { FAVICON_STORE_LIMITS, createFaviconStore, type FaviconStore } from './favicon-store'
import { createHistoryRepository } from './history-repository'
import { MIGRATIONS } from './migrations'
import { createSettingsRepository } from './settings-repository'
import { createShortcutRepository } from './shortcut-repository'

export interface ProfileStorage {
  readonly settings: SettingsService
  readonly favicons: FaviconStore
  readonly history: HistoryService
  readonly bookmarks: BookmarkService
  readonly shortcuts: ShortcutService
  close(): void
}

export function profileDatabasePath(userDataDir: string): string {
  return join(userDataDir, 'profile', 'dainamo.db')
}

/**
 * Opens `<userData>/profile/dainamo.db` and the services built on it. Throws
 * DatabaseTooNewError for a profile written by a newer Dainamo (the caller tells the user).
 * Loading settings and bookmarks, pruning favicons and expiring old history (D-022) read
 * most of the file, so they run inside openDatabase's corruption recovery.
 */
export function openProfileStorage(userDataDir: string, log: Logger): Promise<ProfileStorage> {
  return openDatabase(
    { path: profileDatabasePath(userDataDir), migrations: MIGRATIONS, log },
    async (db) => {
      const settings = await createSettingsService(createSettingsRepository(db, log), log)
      const favicons = createFaviconStore(db)
      const pruned = await favicons.prune(FAVICON_STORE_LIMITS)
      if (pruned.pages > 0 || pruned.icons > 0) log.info('pruned favicons', pruned)
      const bookmarks = await createBookmarkService(createBookmarkRepository(db), log)
      const shortcuts = await createShortcutService(createShortcutRepository(db), log)
      const history = createHistoryService({
        repository: createHistoryRepository(db),
        favicons,
        savedUrls: () => new Set([...bookmarks.urls(), ...shortcuts.urls()]),
        log,
      })
      const expired = await history.expire()
      if (expired > 0) log.info('expired old history', { pages: expired })
      // A page that is neither saved nor in history keeps no favicon link.
      const forgetIcon = (url: string) => {
        history.forgetIconIfUnused(url).catch((error: unknown) => {
          log.error('failed to forget a favicon link', { error })
        })
      }
      bookmarks.onUrlReleased(forgetIcon)
      shortcuts.onUrlReleased(forgetIcon)
      return {
        settings,
        favicons,
        history,
        bookmarks,
        shortcuts,
        close: () => {
          if (db.isOpen) db.close()
        },
      }
    },
  )
}
