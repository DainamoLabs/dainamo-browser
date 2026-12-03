import type { Migration } from '../migrate'
import settings from './001_settings.sql?raw'
import favicons from './002_favicons.sql?raw'
import historyBookmarks from './003_history_bookmarks.sql?raw'
import shortcuts from './004_shortcuts.sql?raw'
import sessionDownloads from './005_session_downloads.sql?raw'
import sitePermissions from './006_site_permissions.sql?raw'
import historySuggestions from './007_history_suggestions.sql?raw'
import bookmarkFoldersPinnedTabs from './008_bookmark_folders_pinned_tabs.sql?raw'
import sessionWindowPlacement from './009_session_window_placement.sql?raw'
import tabGroupsMutedSites from './010_tab_groups_muted_sites.sql?raw'
import adblockExceptions from './011_adblock_exceptions.sql?raw'
import passwords from './012_passwords.sql?raw'
import aiProviders from './013_ai_providers.sql?raw'
import aiPageConsents from './014_ai_page_consents.sql?raw'
import aiConversations from './015_ai_conversations.sql?raw'
import aiTabListConsents from './016_ai_tab_list_consents.sql?raw'

/**
 * Every schema migration, in order. Append only: a released migration is never edited,
 * because profiles that already ran it would not run it again. migrations.test.ts checks
 * that this list matches the .sql files in this directory.
 */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'settings', sql: settings },
  { version: 2, name: 'favicons', sql: favicons },
  { version: 3, name: 'history_bookmarks', sql: historyBookmarks },
  { version: 4, name: 'shortcuts', sql: shortcuts },
  { version: 5, name: 'session_downloads', sql: sessionDownloads },
  { version: 6, name: 'site_permissions', sql: sitePermissions },
  { version: 7, name: 'history_suggestions', sql: historySuggestions },
  { version: 8, name: 'bookmark_folders_pinned_tabs', sql: bookmarkFoldersPinnedTabs },
  { version: 9, name: 'session_window_placement', sql: sessionWindowPlacement },
  { version: 10, name: 'tab_groups_muted_sites', sql: tabGroupsMutedSites },
  { version: 11, name: 'adblock_exceptions', sql: adblockExceptions },
  { version: 12, name: 'passwords', sql: passwords },
  { version: 13, name: 'ai_providers', sql: aiProviders },
  { version: 14, name: 'ai_page_consents', sql: aiPageConsents },
  { version: 15, name: 'ai_conversations', sql: aiConversations },
  { version: 16, name: 'ai_tab_list_consents', sql: aiTabListConsents },
]
