import { join } from 'node:path'
import { createAdblockExceptions, type AdblockExceptions } from '../adblock/exceptions'
import { createBookmarkService, type BookmarkService } from '../services/bookmarks'
import { createHistoryService, type HistoryService } from '../services/history'
import { createMutedSites, type MutedSites } from '../services/muted-sites'
import { createSettingsService, type SettingsService } from '../services/settings'
import { createShortcutService, type ShortcutService } from '../services/shortcuts'
import {
  createSitePermissionService,
  type SitePermissionService,
} from '../services/site-permissions'
import type { Logger } from '../logging'
import { createAdblockExceptionRepository } from './adblock-exception-repository'
import { createBookmarkRepository } from './bookmark-repository'
import { openDatabase } from './database'
import { createDownloadRepository, type DownloadRepository } from './download-repository'
import { FAVICON_STORE_LIMITS, createFaviconStore, type FaviconStore } from './favicon-store'
import { createHistoryRepository } from './history-repository'
import { createLoginRepository, type LoginRepository } from './login-repository'
import { createAiProviderRepository, type AiProviderRepository } from './ai-provider-repository'
import {
  createAiPageConsentRepository,
  createAiTabListConsentRepository,
  type AiPageConsentRepository,
} from './ai-page-consent-repository'
import {
  createAiConversationRepository,
  type AiConversationRepository,
} from './ai-conversation-repository'
import { MIGRATIONS } from './migrations'
import { createMutedSiteRepository } from './muted-site-repository'
import { createSessionRepository, type SessionRepository } from './session-repository'
import { createSettingsRepository } from './settings-repository'
import { createShortcutRepository } from './shortcut-repository'
import { createSitePermissionRepository } from './site-permission-repository'

export interface ProfileStorage {
  readonly settings: SettingsService
  readonly favicons: FaviconStore
  readonly history: HistoryService
  readonly bookmarks: BookmarkService
  readonly shortcuts: ShortcutService
  readonly session: SessionRepository
  readonly downloads: DownloadRepository
  /** Remembered answers to site permission prompts (D-032). */
  readonly sitePermissions: SitePermissionService
  /** Sites muted from the tab menu (D-067). */
  readonly mutedSites: MutedSites
  /** Sites where the user allowed ads and trackers (D-097). */
  readonly adblockExceptions: AdblockExceptions
  /** Saved logins, encrypted, and the "Never saved" sites (D17, D-104). */
  readonly logins: LoginRepository
  /** Model providers and their encrypted API keys (P2-1, D-112). */
  readonly aiProviders: AiProviderRepository
  /** Providers allowed to receive page text without asking (P2-3, D-122). */
  readonly aiPageConsents: AiPageConsentRepository
  /** Saved AI sidebar conversations of regular windows (P3-1, D-135). */
  readonly aiConversations: AiConversationRepository
  /** "Don't ask again" for tab titles and addresses (P3-4, D-152). */
  readonly aiTabListConsents: AiPageConsentRepository
  /** Final paths of downloads a crash or forced quit cut off (their partial files remain). */
  readonly interruptedDownloads: readonly string[]
  close(): void
}

export function profileDatabasePath(userDataDir: string): string {
  return join(userDataDir, 'profile', 'dainamo.db')
}

/**
 * Opens `<userData>/profile/dainamo.db` and the services built on it. Throws
 * DatabaseTooNewError for a profile written by a newer Dainamo (the caller tells the user).
 * Loading settings and bookmarks, pruning favicons, expiring old history (D-022) and
 * recovering the downloads list read most of the file, so they run inside openDatabase's
 * corruption recovery.
 */
export function openProfileStorage(userDataDir: string, log: Logger): Promise<ProfileStorage> {
  return openDatabase(
    { path: profileDatabasePath(userDataDir), migrations: MIGRATIONS, log },
    async (db) => {
      const settings = await createSettingsService(createSettingsRepository(db, log), log)
      const favicons = createFaviconStore(db)
      const pruned = await favicons.prune(FAVICON_STORE_LIMITS)
      if (pruned.pages > 0 || pruned.icons > 0) log.info('pruned favicons', pruned)
      const bookmarks = await createBookmarkService(createBookmarkRepository(db), log, {
        get: () => settings.get('bookmarks.lastFolder'),
        set: (folderId) => settings.set('bookmarks.lastFolder', folderId),
      })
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
      const forgetIcons = (urls: readonly string[]) => {
        history.forgetIconsIfUnused(urls).catch((error: unknown) => {
          log.error('failed to forget favicon links', { error, pages: urls.length })
        })
      }
      bookmarks.onUrlReleased(forgetIcons)
      shortcuts.onUrlReleased((url) => {
        forgetIcons([url])
      })
      const downloads = createDownloadRepository(db)
      // Downloads still "in progress" were cut off by a crash or quit.
      const recovered = await downloads.recover(Date.now())
      if (recovered.interrupted.length > 0 || recovered.pruned > 0) {
        log.info('recovered the downloads list', {
          interrupted: recovered.interrupted.length,
          pruned: recovered.pruned,
        })
      }
      const sitePermissions = await createSitePermissionService(
        createSitePermissionRepository(db),
        log,
      )
      const mutedSites = await createMutedSites(createMutedSiteRepository(db), log)
      const adblockExceptions = await createAdblockExceptions(
        createAdblockExceptionRepository(db),
        log,
      )
      return {
        settings,
        favicons,
        history,
        bookmarks,
        shortcuts,
        session: createSessionRepository(db, log),
        downloads,
        sitePermissions,
        mutedSites,
        adblockExceptions,
        logins: createLoginRepository(db),
        aiProviders: createAiProviderRepository(db),
        aiPageConsents: createAiPageConsentRepository(db),
        aiConversations: createAiConversationRepository(db),
        aiTabListConsents: createAiTabListConsentRepository(db),
        interruptedDownloads: recovered.interrupted,
        close: () => {
          if (db.isOpen) db.close()
        },
      }
    },
  )
}
