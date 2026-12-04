import { z } from 'zod'
import {
  isModelId,
  MAX_API_KEY_LENGTH,
  MAX_BASE_URL_LENGTH,
  MAX_MODEL_ID_LENGTH,
  MAX_MODELS_PER_PROVIDER,
  MAX_PROVIDER_NAME_LENGTH,
  MAX_PROVIDERS,
  PROVIDER_ID_PATTERN,
  PROVIDER_KINDS,
} from '../ai-providers'
import { ADBLOCK_TAB_STATUSES, MAX_ADBLOCK_EXCEPTIONS, MAX_ADBLOCK_SITE_LENGTH } from '../adblock'
import {
  BOOKMARK_DRAG_TOKEN_PATTERN,
  BOOKMARK_LIST_PAGE,
  BOOKMARK_ROOTS,
  FOLDER_TREE_PAGE,
  MAX_BAR_ITEMS,
  MAX_BOOKMARK_DEPTH,
  MAX_BOOKMARK_NODES,
  MAX_BOOKMARK_TITLE_LENGTH,
  MAX_BOOKMARK_URL_LENGTH,
} from '../bookmarks'
import {
  CHAT_FAILURES,
  CHAT_LIMITS,
  CHAT_MESSAGE_ROLES,
  CHAT_MESSAGE_STATUSES,
  CHAT_SEND_OUTCOMES,
  CONSENT_KINDS,
  CONVERSATION_LIMITS,
  MAX_CHAT_LINK_LENGTH,
  MAX_CHAT_MODELS,
  MAX_ERROR_DETAIL_LENGTH,
  MAX_FAILED_PROVIDERS,
  MAX_MODEL_NAME_LENGTH,
  MAX_PROVIDER_ID_LENGTH,
  PAGE_CONFIRMATION_CONTENTS,
} from '../chat'
import { FIND_DIRECTIONS, FIND_STATUSES, MAX_FIND_QUERY_LENGTH } from '../find'
import { HISTORY_CLEAR_RANGES, MAX_HISTORY_PAGE } from '../history'
import { IMPORT_BROWSERS, IMPORT_FAILURES, IMPORT_SOURCES } from '../import'
import {
  ATTACHMENT_KINDS,
  MAX_ATTACHMENT_TITLE_LENGTH,
  MAX_ATTACHMENT_URL_LENGTH,
  MAX_COMPOSER_ATTACHMENTS,
  MAX_PAGE_TEXT_LENGTH,
  MAX_PAGES_PER_MESSAGE,
  MAX_SELECTION_TEXT_LENGTH,
  PAGE_UNSUPPORTED_REASONS,
} from '../page-context'
import { TAB_LIST_LIMITS } from '../tab-list'
import { RESEARCH_LIMITS } from '../research'
import {
  MAX_AUTH_PASSWORD_LENGTH,
  MAX_AUTH_REALM_LENGTH,
  MAX_AUTH_USERNAME_LENGTH,
} from '../http-auth'
import {
  MAX_LOGIN_ORIGIN_LENGTH,
  MAX_LOGIN_PASSWORD_LENGTH,
  MAX_LOGIN_USERNAME_LENGTH,
  MAX_NEVER_SAVED_SITES,
  MAX_SAVED_LOGINS,
} from '../passwords'
import {
  MAX_PERMISSION_ORIGIN_LENGTH,
  PERMISSION_DECISIONS,
  SITE_PERMISSIONS,
} from '../permissions'
import { AI_SIDEBAR_WIDTH, SETTING_KEYS, settingsSchema, type SettingKey } from '../settings/schema'
import {
  HUB_ACTIONS,
  HUB_CONFIG_ID_PATTERN,
  HUB_CONFIG_STATES,
  HUB_CONFIRMATION_PATTERN,
  MAX_HUB_CONFIG_NAME_LENGTH,
  MAX_HUB_CONFIGS,
  MAX_HUB_REASON_LENGTH,
} from '../llm-hub'
import {
  SCREEN_ACCESS_STATES,
  SCREEN_SHARE_LIMITS,
  SHARE_SOURCE_ID_PATTERN,
  SHARE_SOURCE_KINDS,
} from '../screen-share'
import { MAX_SHORTCUT_TITLE_LENGTH, MAX_SHORTCUT_URL_LENGTH, MAX_SHORTCUTS } from '../shortcuts'
import { MAX_TAB_GROUP_NAME_LENGTH, TAB_GROUP_COLORS } from '../tab-groups'
import {
  TAB_ORGANIZER_APPLY_OUTCOMES,
  TAB_ORGANIZER_FAILURES,
  TAB_ORGANIZER_LIMITS,
  TAB_ORGANIZER_START_OUTCOMES,
} from '../tab-organizer'
import { MAX_MATCH_RANGES, MAX_SUGGESTION_QUERY_LENGTH } from '../suggestions/match'
import { MAX_SUGGESTIONS, SUGGESTION_KINDS } from '../suggestions/rank'
import type { SurfaceAccess } from './surface'

/**
 * The complete IPC surface between renderers and the main process.
 *
 * Adding a channel (AGENTS.md "Adding an IPC channel"): declare it here with schemas and
 * access, implement it in src/main/ipc/handlers, expose it in a preload façade, and test
 * valid / invalid / forbidden calls.
 *
 * Preloads import this file with `import type` only, so zod is never bundled into them.
 */

export const platformSchema = z.enum(['darwin', 'win32', 'linux'])

export const appInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
  platform: platformSchema,
  versions: z.object({ electron: z.string(), chrome: z.string(), node: z.string() }),
})

export const windowStateSchema = z.object({
  isMaximized: z.boolean(),
  isFullScreen: z.boolean(),
  isFocused: z.boolean(),
  /** A private window (D-049): the browser UI shows its badge. Fixed for the window's life. */
  isPrivate: z.boolean(),
})

/** Whether Dainamo opens web links from other apps (D-052). */
export const defaultBrowserStatusSchema = z.object({
  /**
   * Registered as the system's handler for both http and https; null when the app cannot
   * tell (Windows: the user's choice in Settings wins over what apps register).
   */
  isDefault: z.boolean().nullable(),
  /**
   * Whether "Make default" can work: false in development runs, which would register the
   * development Electron binary (and in e2e tests).
   */
  canSetDefault: z.boolean(),
  /** What "Make default" does: register (macOS, Linux) or open Windows' default-apps settings. */
  action: z.enum(['register', 'system-settings']),
})

export const tabIdSchema = z.number().int().positive()

/** A tab group's id: unique across the app's windows for its run (D-064). */
export const tabGroupIdSchema = z.number().int().positive()

export const tabGroupStateSchema = z.object({
  id: tabGroupIdSchema,
  /** Cleaned by main (no control or bidi characters); may be empty. Shown as text only. */
  name: z.string().max(MAX_TAB_GROUP_NAME_LENGTH * 2),
  color: z.enum(TAB_GROUP_COLORS),
  /** Its tabs are hidden from the strip (never the active tab: main expands the group). */
  collapsed: z.boolean(),
})

/** A tab's find-in-page state while its find bar is open. */
export const findStateSchema = z.object({
  query: z.string().max(MAX_FIND_QUERY_LENGTH),
  /** 1-based ordinal of the highlighted match; 0 when there is none. */
  activeMatch: z.number().int().min(0),
  matches: z.number().int().min(0),
  status: z.enum(FIND_STATUSES),
})

export const tabStateSchema = z.object({
  id: tabIdSchema,
  /** Committed URL ('' before the first navigation commits). */
  url: z.string(),
  title: z.string().max(1024),
  /** Favicon as a data: URL (fetched by the main process, at most 100 KB decoded), or null. */
  favicon: z.string().max(140_000).nullable(),
  isLoading: z.boolean(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  isCrashed: z.boolean(),
  isAudible: z.boolean(),
  /** The tab's audio is muted (D-055); not kept across restarts or reopening. */
  isMuted: z.boolean(),
  /** Pinned tabs sit at the left of the strip, compact; main keeps them there (D-055). */
  isPinned: z.boolean(),
  /** The tab's group (D-064); a group's tabs are contiguous in `tabs`. */
  groupId: tabGroupIdSchema.nullable(),
  /**
   * Discarded to free memory (D-066): the tab has no page until it is activated, when it
   * loads again with its back/forward list.
   */
  isDiscarded: z.boolean(),
  /** The committed URL has a bookmark (the address bar's star is filled). */
  isBookmarked: z.boolean(),
  /** The last main-frame load failed (net error code); the UI shows the error panel. */
  error: z.object({ code: z.number().int(), url: z.string() }).nullable(),
  /** A page asked to open an external app (mailto:, tel:, …); the UI asks the user. */
  externalRequest: z
    .object({
      id: z.number().int().positive(),
      scheme: z.string(),
      /** The OS app registered for the scheme, when the platform can tell. */
      appName: z.string().nullable(),
      /** Origin of the page that asked. */
      origin: z.string(),
    })
    .nullable(),
  /** The page's zoom in percent (100 when not zoomed). */
  zoomPercent: z.number().int().min(1).max(1000),
  /**
   * The page asked for site permissions (D-032); the UI asks the user. Only the top-level
   * origin's own frames can ask, so `origin` is the site the user sees.
   */
  permissionRequest: z
    .object({
      id: z.number().int().positive(),
      origin: z.string(),
      permissions: z.array(z.enum(SITE_PERMISSIONS)).min(1),
    })
    .nullable(),
  /** Find in page; null while the tab's find bar is closed. */
  find: findStateSchema.nullable(),
  /**
   * A server (401) or proxy (407) asks for a user name and password (D-046); the UI asks the
   * user. `origin` is the site's origin, or `host:port` for a proxy. `realm` is the server's
   * own text, cleaned and truncated by main: untrusted, shown as such.
   */
  authRequest: z
    .object({
      id: z.number().int().positive(),
      kind: z.enum(['server', 'proxy']),
      origin: z.string(),
      realm: z.string().max(MAX_AUTH_REALM_LENGTH * 2),
      /** The server refused the credentials just sent: ask again, saying so. */
      retry: z.boolean(),
      /** The credentials would cross the network unencrypted (plain http, not loopback). */
      insecure: z.boolean(),
      /**
       * Whether the prompt takes the keyboard focus: only when the page had it (main decides),
       * never while the user is typing in the browser UI (D-046).
       */
      takeFocus: z.boolean(),
    })
    .nullable(),
})

export const tabsSnapshotSchema = z.object({
  tabs: z.array(tabStateSchema),
  activeTabId: tabIdSchema.nullable(),
  /** The window's tab groups, in strip order (D-064). */
  groups: z.array(tabGroupStateSchema),
})

const stripCoordinate = z.number().min(-100_000).max(100_000)

/**
 * Where the browser UI draws its tab strip, in CSS px of its window's content (D-065): the
 * strip's box and each visible item (tabs, and group chips) in display order. Main hit-tests
 * cross-window tab drags against it.
 */
export const tabStripLayoutSchema = z.strictObject({
  left: stripCoordinate,
  top: stripCoordinate,
  right: stripCoordinate,
  bottom: stripCoordinate,
  items: z
    .array(
      z.strictObject({
        kind: z.enum(['tab', 'group']),
        id: z.number().int().positive(),
        left: stripCoordinate,
        width: z.number().min(0).max(10_000),
      }),
    )
    .max(2000),
})

/** What a detached drag carries: one tab, or a whole group by its chip. */
export const tabDragSubjectSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('tab'), tabId: tabIdSchema }),
  z.strictObject({ kind: z.literal('group'), groupId: tabGroupIdSchema }),
])

/** A muted site (D-067), as Settings lists it. */
export const mutedSiteSchema = z.object({
  origin: z.string(),
  /** ms since epoch. */
  mutedAt: z.number().int(),
})

/** A tab's ad and tracker blocking (D15): the toolbar shield and its panel. */
export const adblockTabStateSchema = z.object({
  tabId: tabIdSchema,
  status: z.enum(ADBLOCK_TAB_STATUSES),
  /** Requests blocked on the tab's current page (reset when it navigates). */
  blocked: z.number().int().min(0),
  /** The page's site (a host name), for "Allow ads on this site"; null for non-web pages. */
  site: z.string().max(MAX_ADBLOCK_SITE_LENGTH).nullable(),
})

/** A site where the user allowed ads and trackers (D-097), as Settings lists it. */
export const adblockExceptionSchema = z.object({
  site: z.string(),
  /** ms since epoch. */
  addedAt: z.number().int(),
})

/** The filter lists in use and their updates (D-096), for Settings. */
export const adblockListsStateSchema = z.object({
  /** Where the lists in use came from; null when no engine could be loaded. */
  source: z.enum(['bundled', 'downloaded', 'test']).nullable(),
  lists: z.array(z.object({ id: z.string(), version: z.string() })).max(16),
  /** When the lists in use were fetched (bundled: when the release's copies were), ms. */
  listsFetchedAt: z.number().nullable(),
  /** When an update check last started, ms; null if never. */
  lastCheckAt: z.number().nullable(),
  lastOutcome: z.enum(['updated', 'unchanged', 'failed']).nullable(),
  checking: z.boolean(),
})

const inset = z.number().int().min(0).max(10_000)

/** Space the browser UI occupies around the web content area, in CSS px. */
export const contentInsetsSchema = z.strictObject({
  top: inset,
  right: inset,
  bottom: inset,
  left: inset,
})

export const searchEngineInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  template: z.string(),
})

const MAX_URL_LENGTH = 8192
const MAX_TITLE_LENGTH = 1024
const rowId = z.number().int().positive()

export const historyEntrySchema = z.object({
  /** The visit's id. */
  id: rowId,
  urlId: rowId,
  url: z.string(),
  title: z.string(),
  /** ms since epoch. */
  visitedAt: z.number().int(),
})

export const historyCursorSchema = z.strictObject({
  visitedAt: z.number().int().min(0),
  id: rowId,
})

export const historyPageSchema = z.object({
  entries: z.array(historyEntrySchema),
  /** Pass as `after` to get the next page; null when there are no more entries. */
  next: historyCursorSchema.nullable(),
})

export const bookmarkSchema = z.object({
  id: rowId,
  url: z.string(),
  title: z.string(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
})

/** A bookmark or folder of the tree (D-053). */
export const bookmarkNodeSchema = z.object({
  id: rowId,
  /** Null for the two roots. */
  parentId: rowId.nullable(),
  kind: z.enum(['folder', 'url']),
  /** Which fixed root this is; null for every other node. */
  root: z.enum(BOOKMARK_ROOTS).nullable(),
  /** '' for folders. */
  url: z.string(),
  title: z.string(),
  position: z.number().int().min(0),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
})

/** A folder as the bookmarks page shows it: where it is, and what it holds in order. */
export const bookmarkFolderListingSchema = z.object({
  folder: bookmarkNodeSchema,
  /** From a root down to the folder (inclusive). */
  path: z.array(bookmarkNodeSchema).max(MAX_BOOKMARK_DEPTH + 1),
  /** The children from `offset` on, at most `BOOKMARK_LIST_PAGE` of them. */
  children: z.array(bookmarkNodeSchema).max(BOOKMARK_LIST_PAGE),
  /** How many children the folder has in all. */
  total: z.number().int().min(0).max(MAX_BOOKMARK_NODES),
})

/** A folder of the bookmarks page's lazy tree (D-076). */
export const bookmarkTreeFolderSchema = bookmarkNodeSchema.extend({
  /** It has subfolders of its own (the tree shows an expander). */
  hasSubfolders: z.boolean(),
})

/** A page of a folder's subfolders (or the two roots). */
export const bookmarkSubfolderPageSchema = z.object({
  folders: z.array(bookmarkTreeFolderSchema).max(FOLDER_TREE_PAGE),
  /** How many subfolders the folder has in all. */
  total: z.number().int().min(0).max(MAX_BOOKMARK_NODES),
  /**
   * The id of this page's last folder, to pass as `after` for the next page; null when this was
   * the last page.
   */
  next: rowId.nullable(),
  /**
   * The `after` folder is gone or no longer a subfolder of this folder: this is the first page,
   * and the caller replaces what it loaded (D-076).
   */
  restarted: z.boolean(),
})

/** A bookmark drag's token (D-084): a lowercase version 4 UUID. */
export const bookmarkDragTokenSchema = z.string().max(36).regex(BOOKMARK_DRAG_TOKEN_PATTERN)

/**
 * What a drag dropped on the bookmarks bar or the bookmarks page carries (D-075): a bookmark or
 * folder (moved), a tab of the sender's window (its committed page is bookmarked; main reads
 * the URL and title), or a link dragged from a web page or another app (untrusted: main
 * accepts http(s) only and cleans the title).
 */
export const bookmarkDropSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('bookmark'), id: rowId }),
  /**
   * A bookmark or folder dragged from another window's bar or bookmarks page (or from the
   * other surface of this window), named by its drag's token (D-084): main moves the bookmark
   * that drag started with, once.
   */
  z.strictObject({ kind: z.literal('registered'), token: bookmarkDragTokenSchema }),
  z.strictObject({ kind: z.literal('tab'), tabId: tabIdSchema }),
  z.strictObject({
    kind: z.literal('link'),
    url: z.string().min(1).max(MAX_BOOKMARK_URL_LENGTH),
    title: z.string().max(MAX_BOOKMARK_TITLE_LENGTH),
  }),
])

/** One item of the bookmarks bar (text and a stored icon only). */
export const bookmarkBarItemSchema = z.object({
  id: rowId,
  kind: z.enum(['folder', 'url']),
  title: z.string(),
  url: z.string(),
  /** The stored favicon as a data: URL, or null. */
  favicon: z.string().max(140_000).nullable(),
})

/** What the bookmarks bar shows: whether it is on, and the bar root's first items. */
export const bookmarkBarStateSchema = z.object({
  visible: z.boolean(),
  /** The bar root's id (drops on the bar go into it, D-075). */
  rootId: rowId,
  items: z.array(bookmarkBarItemSchema).max(MAX_BAR_ITEMS),
  /** Items in the bar root (more than `items` when some are only in the "»" menu). */
  total: z.number().int().min(0),
})

/** A browser Settings → Import can read from, with its profiles (D-072). */
export const importBrowserSchema = z.object({
  browser: z.enum(IMPORT_BROWSERS),
  /** `needs-access`: macOS keeps Dainamo out of its data until Full Disk Access is given. */
  status: z.enum(['ready', 'needs-access']),
  profiles: z
    .array(
      z.object({
        id: z.string().max(64),
        name: z.string().max(200),
        bookmarks: z.boolean(),
        history: z.boolean(),
      }),
    )
    .max(50),
})

const importCount = z.number().int().min(0)
const importFailureSchema = z.enum(IMPORT_FAILURES)

/** What one import did with the bookmarks it read (D-070). */
export const bookmarkImportPartSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('imported'),
    /** Bookmarks and folders added. */
    added: importCount,
    folders: importCount,
    /** Bookmarks skipped because Dainamo already had their URL. */
    duplicates: importCount,
    /** Non-web bookmarks left out (javascript:, file:, …). */
    invalid: importCount,
    /** More than the limits allow: the rest was left out. */
    truncated: z.boolean(),
    /** The new folder on the bookmarks bar; null when nothing was new. */
    folder: z.object({ id: rowId, title: z.string() }).nullable(),
    /**
     * Saving stopped early, keeping what was added: the import folder was deleted or moved
     * meanwhile (`folder-changed`), or bookmarks filled up (`full`). Null when it ran through.
     */
    stopped: z.enum(['folder-changed', 'full']).nullable(),
  }),
  z.object({ status: z.literal('failed'), reason: importFailureSchema }),
])

/** What one import did with the history it read (D-073). */
export const historyImportPartSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('imported'),
    added: importCount,
    duplicates: importCount,
    invalid: importCount,
    truncated: z.boolean(),
  }),
  z.object({ status: z.literal('failed'), reason: importFailureSchema }),
])

export const importResultSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('finished'),
    /** The user cancelled: what was saved before stays and is counted (D-070). */
    cancelled: z.boolean(),
    bookmarks: bookmarkImportPartSchema.nullable(),
    history: historyImportPartSchema.nullable(),
  }),
  z.object({
    /**
     * dismissed: the file dialog was closed; busy: another import is running; not-found:
     * the browser or profile is not there (any more).
     */
    outcome: z.enum(['dismissed', 'busy', 'not-found']),
  }),
])

export const importProgressSchema = z.object({
  phase: z.enum(['reading', 'saving']),
  bookmarks: importCount,
  visits: importCount,
})

/** The import running now, for a settings page opened or reloaded meanwhile (D-074). */
export const importStateSchema = z.discriminatedUnion('running', [
  z.object({ running: z.literal(false) }),
  z.object({
    running: z.literal(true),
    source: z.enum(IMPORT_SOURCES),
    progress: importProgressSchema.nullable(),
  }),
])

/** An import ended (sent to every settings page that started or followed it). */
export const importFinishedSchema = z.object({
  source: z.enum(IMPORT_SOURCES),
  result: importResultSchema,
})

const folderIndex = z.number().int().min(0).max(MAX_BOOKMARK_NODES)
const menuAnchor = z.strictObject({
  x: z.number().int().min(0).max(10_000),
  y: z.number().int().min(0).max(10_000),
})

export const shortcutSchema = z.object({
  id: rowId,
  url: z.string(),
  /** '' when the user gave no name (the tile shows the host). */
  title: z.string(),
})

/** Settings the new-tab page reads and toggles itself (its customization panel). */
export const NEW_TAB_PREFERENCE_KEYS = [
  'newTab.showShortcuts',
  'newTab.showAiElements',
  'newTab.showWallpaper',
] as const

export const newTabPreferencesSchema = z.object({
  showShortcuts: z.boolean(),
  showAiElements: z.boolean(),
  showWallpaper: z.boolean(),
  /** The chosen image (served at dainamo://newtab/_wallpaper), or null if there is none. */
  wallpaper: z.object({ version: z.string().max(64) }).nullable(),
})

/**
 * Settings dainamo://settings may write with `settings:set`. `downloads.directory` is not one
 * of them: it only ever comes from a native folder dialog opened by main
 * (`settings:choose-download-directory`), never from a page.
 */
export const PAGE_SETTABLE_SETTING_KEYS = [
  'search.engine',
  'startup.behavior',
  'newTab.showShortcuts',
  'newTab.showAiElements',
  'newTab.showWallpaper',
  'downloads.askWhereToSave',
  'appearance.theme',
  'bookmarksBar.visible',
  'performance.discardTabs',
  'adblock.enabled',
  'adblock.updateLists',
  'passwords.offerToSave',
  'ai.saveConversations',
] as const satisfies readonly SettingKey[]

/**
 * "Clear browsing data": history and saved AI conversations (P3-1) for a time range; cookies,
 * site data and the cache always for all time (Chromium cannot clear them by time through
 * Electron). At least one kind.
 */
export const clearBrowsingDataSchema = z
  .strictObject({
    range: z.enum(HISTORY_CLEAR_RANGES),
    history: z.boolean(),
    siteData: z.boolean(),
    cache: z.boolean(),
    /** Saved AI conversations with activity in the range (D-139). */
    aiConversations: z.boolean().optional(),
  })
  .refine(
    (request) =>
      request.history || request.siteData || request.cache || request.aiConversations === true,
  )

export const downloadStateSchema = z.enum(['progressing', 'completed', 'cancelled', 'interrupted'])

/** A download as dainamo://downloads shows it. Where the file was saved is never sent. */
export const downloadSchema = z.object({
  id: rowId,
  /** Without credentials; only the scheme for data: URLs. */
  url: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  receivedBytes: z.number().int().min(0),
  /** 0 when the size is unknown. */
  totalBytes: z.number().int().min(0),
  state: downloadStateSchema,
  paused: z.boolean(),
  /** A paused or interrupted download can continue. */
  canResume: z.boolean(),
  /** ms since epoch. */
  startedAt: z.number().int(),
  endedAt: z.number().int().nullable(),
  /** Completed, but the file is no longer where it was saved. */
  fileMissing: z.boolean(),
})

/** A change to the downloads list, pushed to open downloads pages. */
export const downloadEventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('updated'), download: downloadSchema }),
  z.object({ kind: z.literal('removed'), id: rowId }),
  z.object({ kind: z.literal('cleared') }),
])

/** What the toolbar's downloads button shows. */
export const downloadSummarySchema = z.object({
  /** Downloads in progress (paused ones included). */
  active: z.number().int().min(0),
  receivedBytes: z.number().int().min(0),
  totalBytes: z.number().int().min(0),
  /** An active download has no known size, so overall progress is unknown. */
  indeterminate: z.boolean(),
  /** Downloads started since launch: the button appears with the first one. */
  started: z.number().int().min(0),
})

/** A remembered answer to a site permission prompt (Settings → Privacy). */
export const sitePermissionEntrySchema = z.object({
  origin: z.string(),
  permission: z.enum(SITE_PERMISSIONS),
  decision: z.enum(PERMISSION_DECISIONS),
  updatedAt: z.number().int(),
})

/** The AI sidebar's state (shared by every window; persisted in settings). */
export const aiSidebarStateSchema = z.object({
  open: z.boolean(),
  width: z.number().int().min(AI_SIDEBAR_WIDTH.min).max(AI_SIDEBAR_WIDTH.max),
})

/** Where an internal page opens a link: in its own tab, or a new (background) tab. */
export const openDispositionSchema = z.enum(['current', 'new-tab', 'background-tab'])

const matchRangeSchema = z.tuple([z.number().int().min(0), z.number().int().min(0)]).readonly()

/** One address-bar suggestion as the browser UI and the dropdown show it (text only). */
export const suggestionRowSchema = z.object({
  kind: z.enum(SUGGESTION_KINDS),
  title: z.string().max(MAX_URL_LENGTH),
  detail: z.string().max(MAX_URL_LENGTH),
  titleMatches: z.array(matchRangeSchema).max(MAX_MATCH_RANGES).readonly(),
  detailMatches: z.array(matchRangeSchema).max(MAX_MATCH_RANGES).readonly(),
  fill: z.string().max(MAX_URL_LENGTH),
  removable: z.boolean(),
  favicon: z.string().max(140_000).nullable(),
})

const suggestionRequestId = z.number().int().positive()
const suggestionIndex = z
  .number()
  .int()
  .min(0)
  .max(MAX_SUGGESTIONS - 1)

/** The answer to `suggestions:query`: rows best first, and the inline completion, if any. */
export const suggestionsResultSchema = z.object({
  requestId: suggestionRequestId,
  rows: z.array(suggestionRowSchema).max(MAX_SUGGESTIONS).readonly(),
  /** The typed text completed inline (row 0 opens it); null when nothing is completed. */
  inline: z.string().nullable(),
})

/** What the dropdown overlay renders: main's latest rows and the highlighted one. */
export const suggestionOverlayStateSchema = z.object({
  requestId: suggestionRequestId,
  rows: z.array(suggestionRowSchema).max(MAX_SUGGESTIONS).readonly(),
  /** -1 when no row is highlighted. */
  selected: z.number().int().min(-1),
})

export const suggestionPointerSchema = z.strictObject({
  requestId: suggestionRequestId,
  index: suggestionIndex,
  action: z.enum(['open', 'remove']),
})

const anchorCoordinate = z.number().int().min(0).max(10_000)

/** Why logins cannot be saved: no keyring (Linux), or the OS encryption is unavailable. */
export const loginUnavailableReasonSchema = z.enum(['no-keyring', 'unavailable'])

/**
 * A tab's password manager state (D17): whether its page's exact origin has saved logins
 * (the address bar's key) and the offer to save one. The offer never carries the password:
 * main keeps it until the user answers.
 */
export const loginTabStateSchema = z.object({
  tabId: tabIdSchema,
  /** The committed page's login origin; null for anything but http(s) pages. */
  origin: z.string().max(MAX_LOGIN_ORIGIN_LENGTH).nullable(),
  hasLogins: z.boolean(),
  offer: z
    .object({
      id: z.number().int().positive(),
      /** `unavailable`: the login cannot be saved here (`reason` says why). */
      kind: z.enum(['save', 'update', 'unavailable']),
      origin: z.string().max(MAX_LOGIN_ORIGIN_LENGTH),
      username: z.string().max(MAX_LOGIN_USERNAME_LENGTH),
      /** The site is on plain http (not loopback): the password travelled unencrypted. */
      insecure: z.boolean(),
      reason: loginUnavailableReasonSchema.nullable(),
    })
    .nullable(),
})

/** A saved login on dainamo://passwords: never its password. */
export const loginSummarySchema = z.object({
  id: z.number().int().positive(),
  origin: z.string().max(MAX_LOGIN_ORIGIN_LENGTH),
  username: z.string().max(MAX_LOGIN_USERNAME_LENGTH),
  createdAt: z.number(),
  updatedAt: z.number(),
  lastUsedAt: z.number().nullable(),
  timesUsed: z.number().int().min(0),
})

/** Whether logins can be saved, and how a reveal is re-authenticated (D-104, D-107). */
export const passwordsStatusSchema = z.object({
  available: z.boolean(),
  reason: loginUnavailableReasonSchema.nullable(),
  reauth: z.enum(['touch-id', 'none', 'test']),
})

export const loginIdSchema = z.number().int().positive()

/** A configured model provider as the settings page sees it (P2-1): never its key. */
export const providerIdSchema = z.string().regex(PROVIDER_ID_PATTERN)
export const modelIdSchema = z
  .string()
  .min(1)
  .max(MAX_MODEL_ID_LENGTH)
  // No control, bidi or zero-width characters (the same rule as main's).
  .refine(isModelId)
export const providerKindSchema = z.enum(PROVIDER_KINDS)
export const modelSelectionSchema = z.strictObject({
  providerId: providerIdSchema,
  modelId: modelIdSchema,
})
export const providerViewSchema = z.object({
  id: providerIdSchema,
  kind: providerKindSchema,
  name: z.string().max(MAX_PROVIDER_NAME_LENGTH),
  baseUrl: z.string().max(MAX_BASE_URL_LENGTH),
  enabled: z.boolean(),
  allowPrivateHttp: z.boolean(),
  defaultModel: modelIdSchema.nullable(),
  isDefault: z.boolean(),
  /** Whether a key is stored; the key itself never leaves main. */
  hasKey: z.boolean(),
  /** The key's last four characters, for keys of 20 characters or more. */
  keyHint: z.string().length(4).nullable(),
  network: z.enum(['this-device', 'local-network', 'internet']),
  location: z.enum(['local', 'remote']),
  /** The user chose "Don't ask again" for sending page text to it (P2-3, D-122). */
  pageTextWithoutAsking: z.boolean(),
  /** The user chose "Don't ask again" for sending tab titles and addresses (P3-4, D-152). */
  tabListsWithoutAsking: z.boolean(),
})
export const providersStateSchema = z.object({
  providers: z.array(providerViewSchema).max(MAX_PROVIDERS),
  defaultModel: modelSelectionSchema.nullable(),
  /** Whether API keys can be stored here (Linux without a keyring cannot, D-104). */
  keyStorage: z.object({
    available: z.boolean(),
    reason: z.enum(['no-keyring', 'unavailable']).nullable(),
  }),
})
const endpointProblemSchema = z.enum(['invalid', 'unsupported', 'insecure', 'needs-confirmation'])
const chatErrorCodeSchema = z.enum([
  'unavailable',
  'unauthorized',
  'rate-limited',
  'context-too-long',
  'invalid-request',
  'cancelled',
  'unknown',
])
export const modelViewSchema = z.object({
  id: modelIdSchema,
  displayName: z.string().max(MAX_MODEL_ID_LENGTH),
})
/** A base URL as typed: main checks it (`checkEndpoint`), so only its length is bounded here. */
const baseUrlInput = z.string().min(1).max(MAX_BASE_URL_LENGTH)

/** A model the chat can use (P2-2): ids for requests, names and location for the UI. */
export const chatModelSchema = z.object({
  providerId: z.string().min(1).max(MAX_PROVIDER_ID_LENGTH),
  modelId: z.string().min(1).max(MAX_MODEL_ID_LENGTH),
  /** Cleaned in main (no control or bidi characters). Shown as text only. */
  providerName: z.string().max(MAX_PROVIDER_NAME_LENGTH),
  modelName: z.string().max(MAX_MODEL_NAME_LENGTH),
  /** Where requests go: `remote` models show their destination ("Sent to …"). */
  location: z.enum(['local', 'remote']),
})

/** One LLM Hub config as a renderer sees it (P2-5, D-131): no path, command or output. */
export const hubConfigViewSchema = z.object({
  id: z.string().regex(HUB_CONFIG_ID_PATTERN),
  name: z.string().max(MAX_HUB_CONFIG_NAME_LENGTH),
  state: z.enum(HUB_CONFIG_STATES),
  reason: z.string().max(MAX_HUB_REASON_LENGTH).nullable(),
  waiting: z.boolean(),
  location: z.enum(['local', 'remote']),
})

/** A hub's configs, or why they could not be read (a user-safe message). */
export const hubStatusResultSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('ok'),
    configs: z.array(hubConfigViewSchema).max(MAX_HUB_CONFIGS),
  }),
  z.object({ outcome: z.literal('error'), message: z.string().max(500) }),
])

export const chatConversationIdSchema = z.uuid()
export const chatMessageIdSchema = z.number().int().positive()

const MAX_CHAT_MESSAGE_LENGTH = Math.max(CHAT_LIMITS.maxInputLength, CHAT_LIMITS.maxAnswerLength)

const attachmentIdSchema = z.number().int().positive()

/** What a message carried from a page (P2-3): shown on the message, never its text again. */
const chatMessagePageSchema = z.object({
  kind: z.enum(ATTACHMENT_KINDS),
  /** Untrusted (the page's title), cleaned in main. Shown as text only. */
  title: z.string().max(MAX_ATTACHMENT_TITLE_LENGTH),
  /** The page's address without its fragment. Shown as text only. */
  url: z.string().max(MAX_ATTACHMENT_URL_LENGTH),
  chars: z.number().int().min(0).max(MAX_PAGE_TEXT_LENGTH),
  truncated: z.boolean(),
  /**
   * A selection's text exactly as it was sent, so the conversation shows it (D-123); null
   * for a page (its chip showed the text before sending). Untrusted; shown as text only.
   */
  quote: z.string().max(MAX_SELECTION_TEXT_LENGTH).nullable(),
})

/** One tab of a tab list (P3-2, D-142): its cleaned title and stripped address. Untrusted. */
const tabListEntrySchema = z.object({
  title: z.string().max(TAB_LIST_LIMITS.maxTitleLength * 2),
  address: z.string().max(TAB_LIST_LIMITS.maxAddressLength * 2),
})

/** A message's "My open tabs" (P3-2): the tabs it listed, and how many it left out. */
const chatMessageTabListSchema = z.object({
  kind: z.literal('tab-list'),
  tabs: z.array(tabListEntrySchema).max(TAB_LIST_LIMITS.maxTabs),
  leftOut: z.number().int().min(0).max(TAB_LIST_LIMITS.maxLeftOut),
})

/** What a message carried: pages, a selection, a tab list (P2-3, P3-2). */
export const chatMessageAttachmentSchema = z.discriminatedUnion('kind', [
  chatMessagePageSchema,
  chatMessageTabListSchema,
])

/**
 * Page text or a selection attached to the next message (P2-3, D-121; several tabs, P3-2):
 * exactly what will be sent. `stale`: the tab no longer shows that page, so it cannot be
 * sent. `shared`: the text was cut to share the message's budget with other pages (D-141).
 */
const chatPageAttachmentSchema = chatMessagePageSchema.omit({ quote: true }).extend({
  id: attachmentIdSchema,
  /** Untrusted page text, cleaned and bounded in main. Shown as text only. */
  text: z.string().max(MAX_PAGE_TEXT_LENGTH),
  stale: z.boolean(),
  shared: z.boolean(),
  /** The tab it was read from (the picker marks it attached). */
  tabId: z.number().int().positive(),
})

/** "My open tabs" attached to the next message (P3-2, D-142): exactly what will be sent. */
const chatTabListAttachmentSchema = chatMessageTabListSchema.extend({ id: attachmentIdSchema })

export const chatAttachmentSchema = z.discriminatedUnion('kind', [
  chatPageAttachmentSchema,
  chatTabListAttachmentSchema,
])

/**
 * A send waiting for the user's confirmation (D-122, P3-2's D-143): page text or a tab list
 * would go to the remote provider named here. `pages`: the pages and selection of the new
 * message (title and host); `tabs`: how many tabs its tab list names (null: none); `earlier`:
 * content earlier messages carry goes there for the first time. `asks`: the stored choices
 * "Don't ask again" sets. `canRemember`: it is offered (never in private windows).
 */
export const chatConfirmationSchema = z.object({
  id: z.number().int().positive(),
  providerName: z.string().max(MAX_PROVIDER_NAME_LENGTH),
  content: z.enum(PAGE_CONFIRMATION_CONTENTS),
  canRemember: z.boolean(),
  pages: z
    .array(
      z.object({
        kind: z.enum(ATTACHMENT_KINDS),
        title: z.string().max(MAX_ATTACHMENT_TITLE_LENGTH),
        host: z.string().max(MAX_ATTACHMENT_URL_LENGTH),
      }),
    )
    .max(MAX_PAGES_PER_MESSAGE + 1),
  tabs: z.number().int().min(0).nullable(),
  /** What earlier messages carry that this destination has not received (D-143). */
  earlier: z.array(z.enum(CONSENT_KINDS)).max(CONSENT_KINDS.length),
  asks: z.array(z.enum(CONSENT_KINDS)).min(1).max(CONSENT_KINDS.length),
  /**
   * Research (P3-3, D-148): the run's requests, all to this provider, which this one
   * confirmation covers; null for an ordinary message.
   */
  research: z
    .object({
      requests: z.number().int().min(1).max(RESEARCH_LIMITS.maxRequests),
      perPage: z.boolean(),
    })
    .nullable(),
})

const sourceNumberSchema = z.number().int().min(1).max(RESEARCH_LIMITS.maxSources)

/**
 * What clicking a citation did (P3-3, D-148): switched to its tab, or the tab moved on from
 * the page that was read (with what the user attached, to offer opening it).
 */
export const citationOpenResultSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('switched') }),
  z.object({
    outcome: z.literal('moved-on'),
    title: z.string().max(MAX_ATTACHMENT_TITLE_LENGTH),
    host: z.string().max(MAX_ATTACHMENT_URL_LENGTH),
  }),
])

/**
 * A research answer's sources and citations (P3-3, D-145 to D-148), as main resolved them.
 * The browser UI renders a marker as a citation only for a number in `citations`, and sends
 * that number back to open it; it never decides what a citation points to.
 */
export const chatResearchSchema = z.object({
  /** The pages, numbered from 1 in the order they were attached. Shown as text only. */
  sources: z
    .array(
      z.object({
        number: sourceNumberSchema,
        /** Untrusted (the page's title), cleaned in main. */
        title: z.string().max(MAX_ATTACHMENT_TITLE_LENGTH),
        host: z.string().max(MAX_ATTACHMENT_URL_LENGTH),
        /** It could not be read, so it was not sent. */
        failed: z.boolean(),
        /** Its text was cut to fit the model's request. */
        cut: z.boolean(),
      }),
    )
    .min(RESEARCH_LIMITS.minSources)
    .max(RESEARCH_LIMITS.maxSources),
  /** Source numbers the answer cites that were sent (once it ended). */
  citations: z.array(sourceNumberSchema).max(RESEARCH_LIMITS.maxSources),
  /** Markers with a number that is not a sent source: shown as plain text. */
  invalid: z.number().int().min(0).max(RESEARCH_LIMITS.maxInvalid),
  /** Quotes the answer puts before a citation, and whether the source holds them. */
  quotes: z
    .array(
      z.object({
        numbers: z.array(sourceNumberSchema).min(1).max(RESEARCH_LIMITS.maxNumbersPerMarker),
        /** Model output; shown as text only. */
        text: z.string().max(RESEARCH_LIMITS.maxQuoteLength),
        found: z.boolean(),
      }),
    )
    .max(RESEARCH_LIMITS.maxQuotes),
  requests: z.number().int().min(1).max(RESEARCH_LIMITS.maxRequests),
  perPage: z.boolean(),
  /** While it runs: reading the pages (per-page steps), or writing the answer. */
  progress: z
    .object({
      phase: z.enum(['reading', 'answering']),
      done: z.number().int().min(0).max(RESEARCH_LIMITS.maxSources),
      failed: z.number().int().min(0).max(RESEARCH_LIMITS.maxSources),
      total: z.number().int().min(0).max(RESEARCH_LIMITS.maxSources),
    })
    .nullable(),
})

/** One message of the window's conversation. Its text is untrusted (model output). */
export const chatMessageSchema = z.object({
  id: chatMessageIdSchema,
  role: z.enum(CHAT_MESSAGE_ROLES),
  text: z.string().max(MAX_CHAT_MESSAGE_LENGTH),
  /** What a user message carried: pages, a selection, a tab list (P2-3, P3-2). */
  attachments: z
    .array(chatMessageAttachmentSchema)
    .max(CONVERSATION_LIMITS.maxAttachmentsPerMessage),
  status: z.enum(CHAT_MESSAGE_STATUSES),
  /** The model that wrote an answer (null for the user's messages). */
  model: chatModelSchema.nullable(),
  /** The answer was cut: the model's own limit or the chat's (`CHAT_LIMITS`). */
  truncated: z.boolean(),
  error: z
    .object({
      code: z.enum(CHAT_FAILURES),
      /** The provider's own words, cleaned; may be empty. Shown as text only. */
      detail: z.string().max(MAX_ERROR_DETAIL_LENGTH),
    })
    .nullable(),
  /** A research answer's sources and citations (P3-3); null for an ordinary answer. */
  research: chatResearchSchema.nullable(),
})

/**
 * A window's chat as the AI sidebar renders it (D-115). Main owns it; the sidebar renders this
 * snapshot and appends `chat:delta` events to the streaming answer.
 */
export const chatSnapshotSchema = z.object({
  conversationId: chatConversationIdSchema,
  /** The window is private: its chat is kept in memory only, never saved (D-115, D-139). */
  isPrivate: z.boolean(),
  /**
   * The conversation is saved to the profile as it changes (P3-1, D-135): a regular window
   * with "Save AI conversations" on. Otherwise it is gone when the window closes.
   */
  saved: z.boolean(),
  /**
   * Its title: the first question, shortened, or what the user renamed it to (D-137); null
   * before the first message. Untrusted (the user's or a stored text); shown as text only.
   */
  title: z
    .string()
    .max(CONVERSATION_LIMITS.maxTitleLength * 2)
    .nullable(),
  messages: z.array(chatMessageSchema).max(CHAT_LIMITS.maxMessages),
  /** An answer is streaming (the last message). */
  streaming: z.boolean(),
  /** The model the next message goes to; null when no model is set up. */
  model: chatModelSchema.nullable(),
  /** Some provider is set up: the model picker has something to list. */
  hasProviders: z.boolean(),
  canRegenerate: z.boolean(),
  /** The conversation reached its limits: only a new chat continues. */
  full: z.boolean(),
  /** What is attached to the next message, in the order attached (P2-3, P3-2). */
  attachments: z.array(chatAttachmentSchema).max(MAX_COMPOSER_ATTACHMENTS),
  /** A send waiting for the user to confirm page text going to a remote provider. */
  confirmation: chatConfirmationSchema.nullable(),
  /**
   * Research over the attached pages (P3-3, D-145): offered when two or more pages are
   * attached; how many requests it would make to the model (`perPage`: one per page, then one
   * to combine). `blocked`: a selection or a tab list is attached too, which research does not
   * take. Null when fewer than two pages are attached or no model is set up.
   */
  research: z
    .object({
      pages: z.number().int().min(RESEARCH_LIMITS.minSources).max(RESEARCH_LIMITS.maxSources),
      requests: z.number().int().min(1).max(RESEARCH_LIMITS.maxRequests),
      perPage: z.boolean(),
      blocked: z.boolean(),
    })
    .nullable(),
})

/**
 * How a page action ended (P2-3): attached, a send outcome, or `unsupported` with the reason
 * the page cannot be read.
 */
export const pageActionResultSchema = z.object({
  outcome: z.enum([...CHAT_SEND_OUTCOMES, 'attached', 'unsupported']),
  reason: z.enum(PAGE_UNSUPPORTED_REASONS).nullable(),
})

/** Tabs the picker lists at most (a window's tabs past it are not offered). */
export const MAX_LISTED_TABS = 500

/** A tab in the picker (P3-2, D-140): from main's own tab state, never read from the page. */
export const chatTabChoiceSchema = z.object({
  tabId: tabIdSchema,
  /** Cleaned in main; untrusted (the page's). Shown as text only. */
  title: z.string().max(MAX_ATTACHMENT_TITLE_LENGTH),
  /** The page's host ('' when it has none). Shown as text only. */
  host: z.string().max(MAX_ATTACHMENT_URL_LENGTH),
  /** Why it cannot be read (D-121), known before reading; null if it may be. */
  reason: z.enum(PAGE_UNSUPPORTED_REASONS).nullable(),
  /** It has no page now (discarded or not loaded since a restore): "Load and attach". */
  unloaded: z.boolean(),
  active: z.boolean(),
  /** A current chip of the next message holds its page. */
  attached: z.boolean(),
})

/** How attaching one tab ended (P3-2). */
export const tabAttachResultSchema = z.object({
  tabId: tabIdSchema,
  outcome: z.enum(['attached', 'unsupported', 'unloaded', 'limit', 'missing', 'busy']),
  reason: z.enum(PAGE_UNSUPPORTED_REASONS).nullable(),
})

/** Text appended to a streaming answer: `offset` is the answer's length before it. */
export const chatDeltaSchema = z.object({
  conversationId: chatConversationIdSchema,
  messageId: chatMessageIdSchema,
  offset: z.number().int().min(0).max(CHAT_LIMITS.maxAnswerLength),
  text: z.string().min(1).max(CHAT_LIMITS.maxAnswerLength),
})

/** The model picker's list: every provider's models, and the providers that could not list. */
export const chatModelListingSchema = z.object({
  models: z.array(chatModelSchema).max(MAX_CHAT_MODELS),
  failed: z.array(z.string().max(MAX_PROVIDER_NAME_LENGTH)).max(MAX_FAILED_PROVIDERS),
})

const chatSendResponse = z.object({ outcome: z.enum(CHAT_SEND_OUTCOMES) })
/** Research, or answering one again: also `too-soon` (once a second per window, D-145). */
const chatResearchResponse = z.object({ outcome: z.enum([...CHAT_SEND_OUTCOMES, 'too-soon']) })

/** The model Ask AI on the new-tab page would use (D-126). */
const newTabAiStatusSchema = z.object({
  model: chatModelSchema.nullable(),
  hasProviders: z.boolean(),
})

/**
 * What `newtab:ask-ai` did (D-125, D-129): the chat's outcomes, or nothing sent because the
 * window's model is not the one the page showed (`model-changed`) or the window asked less
 * than a second ago (`too-soon`). A question held by the sidebar's page text confirmation is
 * `needs-confirmation` (the chat has it, in the confirmation card; D-134); the page never
 * attaches a page, so `page-changed` cannot happen (P2-3, D-124).
 */
export const NEW_TAB_ASK_OUTCOMES = [
  'sent',
  'needs-confirmation',
  'busy',
  'no-model',
  'full',
  'nothing',
  'model-changed',
  'too-soon',
] as const
export type NewTabAskOutcome = (typeof NEW_TAB_ASK_OUTCOMES)[number]
const conversationRequest = z.strictObject({ conversationId: chatConversationIdSchema })

/** A saved conversation in the sidebar's list (P3-1, D-138). */
export const conversationSummarySchema = z.object({
  id: chatConversationIdSchema,
  /** Cleaned in main; may be empty (shown as "Untitled chat"). Shown as text only. */
  title: z.string().max(CONVERSATION_LIMITS.maxTitleLength * 2),
  /** When it last changed (ms since epoch). */
  updatedAt: z.number().int().min(0),
  messageCount: z.number().int().min(0).max(CHAT_LIMITS.maxMessages),
  /** It is this window's conversation. */
  current: z.boolean(),
  /** Another window has it open: opening it here moves it (D-138). */
  openElsewhere: z.boolean(),
})

/** Where the next page of the list starts: after this conversation. */
const conversationCursorSchema = z.strictObject({
  updatedAt: z.number().int().min(0),
  id: chatConversationIdSchema,
})

/**
 * A page of the list, newest first. `saving`: "Save AI conversations" is on; when it is off,
 * nothing is listed (D-139).
 */
export const conversationListSchema = z.object({
  saving: z.boolean(),
  conversations: z.array(conversationSummarySchema).max(CONVERSATION_LIMITS.pageSize),
  next: conversationCursorSchema.nullable(),
})

/**
 * What opening a saved conversation did: `opened` (the snapshot is it), or `busy` (another
 * window is answering in it, so it was not moved). An id that is not stored is refused.
 */
export const CONVERSATION_OPEN_OUTCOMES = ['opened', 'busy'] as const

/** A panel state's id (P3-4): unique across windows; intents name the state they answer. */
const organizerIdSchema = z.number().int().positive()
const organizerTabNumber = z.number().int().min(1).max(TAB_ORGANIZER_LIMITS.maxTabs)
/** The model a suggestion goes to, as the panel names it (cleaned in main). */
const organizerModelSchema = z.object({
  providerName: z.string().max(MAX_PROVIDER_NAME_LENGTH),
  modelName: z.string().max(MAX_MODEL_NAME_LENGTH),
  location: z.enum(['local', 'remote']),
})
/** A tab of a proposal: its number and what was sent for it (shown as text only). */
const organizerTabSchema = z.object({
  number: organizerTabNumber,
  title: z.string().max(TAB_ORGANIZER_LIMITS.maxTitleLength * 2),
  address: z.string().max(TAB_ORGANIZER_LIMITS.maxAddressLength * 2),
})
const organizerGroupSchema = z.object({
  index: z
    .number()
    .int()
    .min(0)
    .max(TAB_ORGANIZER_LIMITS.maxGroups - 1),
  name: z.string().max(MAX_TAB_GROUP_NAME_LENGTH * 2),
  color: z.enum(TAB_GROUP_COLORS),
  tabs: z.array(organizerTabSchema).min(1).max(TAB_ORGANIZER_LIMITS.maxTabs),
})

/**
 * A window's tab organizer panel (P3-4, D-150 to D-154), as main keeps it: closed (`idle`),
 * no model, too few tabs, the remote confirmation, a suggestion running, a proposal to edit
 * and apply, an error, or what an apply skipped. Titles and addresses are what was (or would
 * be) sent; the browser UI renders them as text only.
 */
export const tabOrganizerStateSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('idle') }),
  z.object({ status: z.literal('no-model'), id: organizerIdSchema, hasProviders: z.boolean() }),
  z.object({
    status: z.literal('too-few'),
    id: organizerIdSchema,
    count: z.number().int().min(0),
  }),
  z.object({
    status: z.literal('confirm'),
    id: organizerIdSchema,
    model: organizerModelSchema,
    tabCount: z.number().int().min(1).max(TAB_ORGANIZER_LIMITS.maxTabs),
    /** Ungrouped tabs past `maxTabs`, which are not sent. */
    leftOut: z.number().int().min(0),
    /** "Don't ask again" is offered (never in a private window). */
    canRemember: z.boolean(),
  }),
  z.object({
    status: z.literal('working'),
    id: organizerIdSchema,
    model: organizerModelSchema,
    tabCount: z.number().int().min(1).max(TAB_ORGANIZER_LIMITS.maxTabs),
    leftOut: z.number().int().min(0),
  }),
  z.object({
    status: z.literal('proposal'),
    id: organizerIdSchema,
    model: organizerModelSchema,
    groups: z.array(organizerGroupSchema).min(1).max(TAB_ORGANIZER_LIMITS.maxGroups),
    /** Offered tabs the proposal leaves out. */
    ungrouped: z.number().int().min(0).max(TAB_ORGANIZER_LIMITS.maxTabs),
  }),
  z.object({
    status: z.literal('error'),
    id: organizerIdSchema,
    model: organizerModelSchema.nullable(),
    failure: z.enum(TAB_ORGANIZER_FAILURES),
    /** The provider's own message, cleaned (empty when there is none). */
    detail: z.string().max(MAX_ERROR_DETAIL_LENGTH),
  }),
  z.object({
    status: z.literal('applied'),
    id: organizerIdSchema,
    groups: z.number().int().min(0).max(TAB_ORGANIZER_LIMITS.maxGroups),
    tabs: z.number().int().min(0).max(TAB_ORGANIZER_LIMITS.maxTabs),
    /** Tabs left out because they closed, moved, were pinned or grouped meanwhile. */
    skipped: z.number().int().min(1).max(TAB_ORGANIZER_LIMITS.maxTabs),
  }),
])

/** A screen-sharing request's id (D18): unique for the app's run; intents name the one they answer. */
const shareRequestIdSchema = z.number().int().positive()
const shareSourceIdSchema = z.string().max(16).regex(SHARE_SOURCE_ID_PATTERN)
const MAX_SHARE_SOURCES =
  SCREEN_SHARE_LIMITS.maxScreens + SCREEN_SHARE_LIMITS.maxWindows + SCREEN_SHARE_LIMITS.maxTabs
/**
 * A picker row (D-157): main's opaque id for it, what it is, its cleaned name (a window or tab
 * title is untrusted text, shown as text only), a tab's host, and a small JPEG thumbnail of a
 * screen or window.
 */
const shareSourceSchema = z.object({
  id: shareSourceIdSchema,
  kind: z.enum(SHARE_SOURCE_KINDS),
  name: z.string().max(SCREEN_SHARE_LIMITS.maxNameLength * 2),
  detail: z.string().max(SCREEN_SHARE_LIMITS.maxDetailLength),
  thumbnail: z
    .string()
    .max(SCREEN_SHARE_LIMITS.maxThumbnailLength)
    .regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/)
    .nullable(),
})
/**
 * The window's screen-sharing picker (D-156, D-157): which site asks (its tab and origin),
 * whether the page asked for audio, the rows offered so far (`loading` while screens and
 * windows are being listed) and whether the OS lets Dainamo capture screens and windows.
 */
export const screenSharePickerSchema = z.object({
  requestId: shareRequestIdSchema,
  tabId: tabIdSchema,
  origin: z.string().max(MAX_PERMISSION_ORIGIN_LENGTH),
  audioRequested: z.boolean(),
  loading: z.boolean(),
  screenAccess: z.enum(SCREEN_ACCESS_STATES),
  /** macOS: a button opens System Settings at Screen & System Audio Recording. */
  canOpenSystemSettings: z.boolean(),
  sources: z.array(shareSourceSchema).max(MAX_SHARE_SOURCES),
})
/** A tab of the window sharing something (D-158): the indicator names what and with whom. */
const activeShareSchema = z.object({
  tabId: tabIdSchema,
  origin: z.string().max(MAX_PERMISSION_ORIGIN_LENGTH),
  kind: z.enum(SHARE_SOURCE_KINDS),
  name: z.string().max(SCREEN_SHARE_LIMITS.maxNameLength * 2),
})
/** A tab of the window that another tab's page captures (D-158): who sees it. */
const capturedTabSchema = z.object({
  tabId: tabIdSchema,
  origin: z.string().max(MAX_PERMISSION_ORIGIN_LENGTH),
})
/**
 * A window's screen sharing: its picker, if one is open, its tabs that share, its tabs that
 * are being shared, and its tabs whose page was stopped for a legacy capture request (D-156).
 */
export const screenShareStateSchema = z.object({
  picker: screenSharePickerSchema.nullable(),
  shares: z.array(activeShareSchema).max(1000),
  captured: z.array(capturedTabSchema).max(1000),
  stopped: z.array(tabIdSchema).max(1000),
})

const noRequest = z.undefined()
const noResponse = z.void()
const tabRequest = z.strictObject({ tabId: tabIdSchema })
const downloadRequest = z.strictObject({ id: rowId })

export const invokeContract = {
  'app:get-info': {
    request: noRequest,
    response: appInfoSchema,
    access: { chrome: true, internal: ['settings'] },
  },
  'window:get-state': {
    request: noRequest,
    response: windowStateSchema,
    access: { chrome: true },
  },
  /**
   * Windows and Linux: shows the application menu at `anchor` (browser UI CSS px). The window
   * has no native menu bar (its title bar is the browser UI's), so this is how the menu,
   * and its Window list (D-063), is reached there.
   */
  'window:show-app-menu': {
    request: z.strictObject({ anchor: menuAnchor }),
    response: noResponse,
    access: { chrome: true },
  },
  'tabs:get-state': {
    request: noRequest,
    response: tabsSnapshotSchema,
    access: { chrome: true },
  },
  'tabs:create': {
    request: z
      .strictObject({
        /** Defaults to the new-tab page. Only web and internal page URLs are accepted. */
        url: z.string().max(8192).optional(),
        /** Defaults to true. */
        active: z.boolean().optional(),
      })
      .optional(),
    response: tabIdSchema,
    access: { chrome: true },
  },
  'tabs:activate': { request: tabRequest, response: noResponse, access: { chrome: true } },
  'tabs:close': { request: tabRequest, response: noResponse, access: { chrome: true } },
  'tabs:reload': {
    request: z.strictObject({ tabId: tabIdSchema, bypassCache: z.boolean().optional() }),
    response: noResponse,
    access: { chrome: true },
  },
  /** Navigates to address-bar input: a URL or a search, classified by the main process. */
  'tabs:navigate': {
    request: z.strictObject({ tabId: tabIdSchema, input: z.string().min(1).max(8192) }),
    response: noResponse,
    access: { chrome: true },
  },
  'tabs:go-back': { request: tabRequest, response: noResponse, access: { chrome: true } },
  'tabs:go-forward': { request: tabRequest, response: noResponse, access: { chrome: true } },
  'tabs:stop': { request: tabRequest, response: noResponse, access: { chrome: true } },
  'tabs:resolve-external-request': {
    request: z.strictObject({
      tabId: tabIdSchema,
      requestId: z.number().int().positive(),
      allow: z.boolean(),
    }),
    response: noResponse,
    access: { chrome: true },
  },
  /** Zooms the tab's page (the zoom indicator's reset; shortcuts are handled in main). */
  'tabs:zoom': {
    request: z.strictObject({ tabId: tabIdSchema, direction: z.enum(['in', 'out', 'reset']) }),
    response: noResponse,
    access: { chrome: true },
  },
  /** Answers the tab's pending permission prompt; the answer is remembered for its origin. */
  'permissions:resolve-request': {
    request: z.strictObject({
      tabId: tabIdSchema,
      requestId: z.number().int().positive(),
      allow: z.boolean(),
    }),
    response: noResponse,
    access: { chrome: true },
  },
  /**
   * Answers the tab's pending sign-in prompt: credentials go to the waiting request and are
   * never stored or logged by Dainamo; null cancels (the page shows the server's 401 body).
   */
  'auth:resolve-request': {
    request: z.strictObject({
      tabId: tabIdSchema,
      requestId: z.number().int().positive(),
      credentials: z
        .strictObject({
          username: z.string().max(MAX_AUTH_USERNAME_LENGTH),
          password: z.string().max(MAX_AUTH_PASSWORD_LENGTH),
        })
        .nullable(),
    }),
    response: noResponse,
    access: { chrome: true },
  },
  /** Every remembered site permission decision. */
  'permissions:list': {
    request: noRequest,
    response: z.array(sitePermissionEntrySchema),
    access: { internal: ['settings'] },
  },
  /** Sites muted from the tab menu (D-067), in the profile (not private windows'). */
  'muted-sites:list': {
    request: noRequest,
    response: z.array(mutedSiteSchema),
    access: { internal: ['settings'] },
  },
  /** Unmutes a site: its open tabs play sound again. */
  'muted-sites:remove': {
    request: z.strictObject({ origin: z.string().min(1).max(MAX_PERMISSION_ORIGIN_LENGTH) }),
    response: noResponse,
    access: { internal: ['settings'] },
  },
  /** The toolbar shield of a tab of this window (D15): its status and blocked count. */
  'adblock:get-tab-state': {
    request: tabRequest,
    response: adblockTabStateSchema,
    access: { chrome: true },
  },
  /**
   * "Allow ads on this site" in the shield's panel: an exception for the tab's site (main
   * reads it from the tab, never from the UI), kept in the profile (private windows: in
   * memory). The tab reloads.
   */
  'adblock:set-site-allowed': {
    request: z.strictObject({ tabId: tabIdSchema, allowed: z.boolean() }),
    response: adblockTabStateSchema,
    access: { chrome: true },
  },
  /** Sites with an exception, in the profile (not private windows'). */
  'adblock:list-exceptions': {
    request: noRequest,
    response: z.array(adblockExceptionSchema).max(MAX_ADBLOCK_EXCEPTIONS),
    access: { internal: ['settings'] },
  },
  /** Blocks ads on a site again. */
  'adblock:remove-exception': {
    request: z.strictObject({ site: z.string().min(1).max(MAX_ADBLOCK_SITE_LENGTH) }),
    response: noResponse,
    access: { internal: ['settings'] },
  },
  /** The filter lists in use and the last update check. */
  'adblock:get-lists': {
    request: noRequest,
    response: adblockListsStateSchema,
    access: { internal: ['settings'] },
  },
  /** The password manager's state of a tab of this window (D17): key button and offer. */
  'passwords:get-tab-state': {
    request: tabRequest,
    response: loginTabStateSchema,
    access: { chrome: true },
  },
  /** The user's answer to a tab's offer to save a login. */
  'passwords:resolve-offer': {
    request: z.strictObject({
      tabId: tabIdSchema,
      offerId: z.number().int().positive(),
      action: z.enum(['save', 'never', 'dismiss']),
    }),
    response: noResponse,
    access: { chrome: true },
  },
  /**
   * The user names saved for the exact origin of the tab's committed page (the key button's
   * chooser). Main reads the origin from the tab, never from the browser UI.
   */
  'passwords:accounts': {
    request: tabRequest,
    response: z.object({
      origin: z.string().max(MAX_LOGIN_ORIGIN_LENGTH).nullable(),
      insecure: z.boolean(),
      accounts: z
        .array(
          z.object({
            id: loginIdSchema,
            username: z.string().max(MAX_LOGIN_USERNAME_LENGTH),
          }),
        )
        .max(MAX_SAVED_LOGINS),
    }),
    access: { chrome: true },
  },
  /**
   * Fills a saved login into the tab's page, on the user's click in the chooser: only if
   * the login's origin is exactly the committed page's. The password never leaves main.
   */
  'passwords:fill': {
    request: z.strictObject({ tabId: tabIdSchema, loginId: loginIdSchema }),
    response: z.object({ outcome: z.enum(['filled', 'no-field', 'refused']) }),
    access: { chrome: true },
  },
  /** The saved login for a tab's HTTP sign-in prompt (D-046), to prefill its user name. */
  'passwords:auth-saved': {
    request: z.strictObject({ tabId: tabIdSchema, requestId: z.number().int().positive() }),
    response: z
      .object({ id: loginIdSchema, username: z.string().max(MAX_LOGIN_USERNAME_LENGTH) })
      .nullable(),
    access: { chrome: true },
  },
  /** Signs a tab's HTTP sign-in prompt in with a saved login (main supplies the password). */
  'passwords:auth-sign-in': {
    request: z.strictObject({
      tabId: tabIdSchema,
      requestId: z.number().int().positive(),
      loginId: loginIdSchema,
    }),
    response: noResponse,
    access: { chrome: true },
  },
  /** Whether logins can be saved here, and the kind of re-authentication. */
  'passwords:status': {
    request: noRequest,
    response: passwordsStatusSchema,
    access: { internal: ['passwords'] },
  },
  /** Every saved login, without passwords. */
  'passwords:list': {
    request: noRequest,
    response: z.array(loginSummarySchema).max(MAX_SAVED_LOGINS),
    access: { internal: ['passwords'] },
  },
  /** Shows a login's password after re-authentication (D-107). */
  'passwords:reveal': {
    request: z.strictObject({ id: loginIdSchema }),
    response: z.discriminatedUnion('outcome', [
      z.object({
        outcome: z.literal('revealed'),
        password: z.string().max(MAX_LOGIN_PASSWORD_LENGTH),
      }),
      z.object({ outcome: z.enum(['denied', 'missing']) }),
    ]),
    access: { internal: ['passwords'] },
  },
  /** Copies a login's password to the clipboard in main, after re-authentication. */
  'passwords:copy': {
    request: z.strictObject({ id: loginIdSchema }),
    response: z.object({ outcome: z.enum(['copied', 'denied', 'missing']) }),
    access: { internal: ['passwords'] },
  },
  /** Changes a login's user name and/or password. */
  'passwords:edit': {
    request: z
      .strictObject({
        id: loginIdSchema,
        username: z.string().max(MAX_LOGIN_USERNAME_LENGTH).optional(),
        password: z.string().min(1).max(MAX_LOGIN_PASSWORD_LENGTH).optional(),
      })
      .refine((value) => value.username !== undefined || value.password !== undefined),
    response: z.object({ outcome: z.enum(['edited', 'missing', 'conflict']) }),
    access: { internal: ['passwords'] },
  },
  'passwords:remove': {
    request: z.strictObject({ id: loginIdSchema }),
    response: noResponse,
    access: { internal: ['passwords'] },
  },
  /** Sites where the user chose "Never" (D-105). */
  'passwords:list-never-saved': {
    request: noRequest,
    response: z
      .array(z.object({ origin: z.string().max(MAX_LOGIN_ORIGIN_LENGTH), addedAt: z.number() }))
      .max(MAX_NEVER_SAVED_SITES),
    access: { internal: ['passwords'] },
  },
  'passwords:remove-never-saved': {
    request: z.strictObject({ origin: z.string().min(1).max(MAX_LOGIN_ORIGIN_LENGTH) }),
    response: noResponse,
    access: { internal: ['passwords'] },
  },
  /**
   * Exports every login to a CSV file the user picks in a native dialog, after
   * re-authentication (D-108). The file holds passwords in plain text: the page warns first.
   */
  'passwords:export': {
    request: noRequest,
    response: z.object({
      outcome: z.enum(['saved', 'cancelled', 'denied', 'failed', 'busy']),
      count: z.number().int().min(0),
    }),
    access: { internal: ['passwords'] },
  },
  /** Imports logins from a CSV file the user picks in a native dialog (D-108). */
  'passwords:import': {
    request: noRequest,
    response: z.object({
      outcome: z.enum(['imported', 'cancelled', 'failed', 'busy', 'unavailable']),
      reason: z
        .enum(['too-large', 'not-csv', 'no-columns', 'too-many-rows', 'unreadable'])
        .nullable(),
      imported: z.number().int().min(0),
      duplicates: z.number().int().min(0),
      conflicts: z.number().int().min(0),
      invalid: z.number().int().min(0),
      skipped: z.number().int().min(0),
    }),
    access: { internal: ['passwords'] },
  },
  /** Model providers, the default model and whether keys can be stored (P2-1). */
  'ai:get-providers': {
    request: noRequest,
    response: providersStateSchema,
    access: { internal: ['settings'] },
  },
  /** Adds a provider (nothing is contacted). A cloud kind's address is fixed by main. */
  'ai:add-provider': {
    request: z.strictObject({
      kind: providerKindSchema,
      name: z.string().max(MAX_PROVIDER_NAME_LENGTH).optional(),
      baseUrl: baseUrlInput.optional(),
      /** The user confirmed plain http to a local-network address. */
      allowPrivateHttp: z.boolean(),
    }),
    response: z.discriminatedUnion('outcome', [
      z.object({ outcome: z.literal('added'), provider: providerViewSchema }),
      z.object({ outcome: z.literal('invalid-url'), reason: endpointProblemSchema }),
      z.object({ outcome: z.literal('too-many') }),
    ]),
    access: { internal: ['settings'] },
  },
  /** Renames, re-points, enables or disables a provider. A new origin deletes its key. */
  'ai:update-provider': {
    request: z
      .strictObject({
        id: providerIdSchema,
        name: z.string().max(MAX_PROVIDER_NAME_LENGTH).optional(),
        baseUrl: baseUrlInput.optional(),
        enabled: z.boolean().optional(),
        allowPrivateHttp: z.boolean().optional(),
      })
      .refine(
        (value) =>
          value.name !== undefined ||
          value.baseUrl !== undefined ||
          value.enabled !== undefined ||
          value.allowPrivateHttp !== undefined,
      ),
    response: z.discriminatedUnion('outcome', [
      z.object({
        outcome: z.literal('updated'),
        provider: providerViewSchema,
        keyRemoved: z.boolean(),
      }),
      z.object({ outcome: z.literal('invalid-url'), reason: endpointProblemSchema }),
      z.object({ outcome: z.literal('missing') }),
    ]),
    access: { internal: ['settings'] },
  },
  /** Removes a provider and deletes its key. */
  'ai:remove-provider': {
    request: z.strictObject({ id: providerIdSchema }),
    response: noResponse,
    access: { internal: ['settings'] },
  },
  /** Stores a provider's API key, encrypted in main (write-only: no channel reads it back). */
  'ai:set-key': {
    request: z.strictObject({
      id: providerIdSchema,
      key: z.string().min(1).max(MAX_API_KEY_LENGTH),
    }),
    response: z.discriminatedUnion('outcome', [
      z.object({ outcome: z.enum(['saved', 'missing', 'not-needed', 'invalid']) }),
      z.object({
        outcome: z.literal('unavailable'),
        reason: z.enum(['no-keyring', 'unavailable']),
      }),
    ]),
    access: { internal: ['settings'] },
  },
  'ai:clear-key': {
    request: z.strictObject({ id: providerIdSchema }),
    response: noResponse,
    access: { internal: ['settings'] },
  },
  /** "Ask again": page text to this provider needs confirmation again (P2-3, D-122). */
  'ai:ask-before-page-text': {
    request: z.strictObject({ id: providerIdSchema }),
    response: noResponse,
    access: { internal: ['settings'] },
  },
  /** How many AI conversations are saved (Settings → AI, P3-1). */
  'ai:count-conversations': {
    request: noRequest,
    response: z.object({ count: z.number().int().min(0) }),
    access: { internal: ['settings'] },
  },
  /**
   * "Delete all conversations" (Settings → AI): every saved conversation, with its page text.
   * Windows showing one get a new, empty chat; private windows' chats are not saved, so they
   * are not touched.
   */
  'ai:delete-all-conversations': {
    request: noRequest,
    response: z.object({ deleted: z.number().int().min(0) }),
    access: { internal: ['settings'] },
  },
  /** "Ask again": tab titles and addresses to this provider need confirmation (P3-4, D-152). */
  'ai:ask-before-tab-lists': {
    request: z.strictObject({ id: providerIdSchema }),
    response: noResponse,
    access: { internal: ['settings'] },
  },
  /**
   * "Test connection": lists the provider's models, on the user's click (also for a disabled
   * provider). The error message is user-safe (never a response body).
   */
  'ai:list-models': {
    request: z.strictObject({ id: providerIdSchema }),
    response: z.discriminatedUnion('outcome', [
      z.object({
        outcome: z.literal('ok'),
        models: z.array(modelViewSchema).max(MAX_MODELS_PER_PROVIDER),
      }),
      z.object({
        outcome: z.literal('error'),
        code: chatErrorCodeSchema,
        message: z.string().max(500),
      }),
    ]),
    access: { internal: ['settings'] },
  },
  /** Chooses the default model (and that provider's model); null: no default. */
  'ai:set-default-model': {
    request: z.strictObject({ selection: modelSelectionSchema.nullable() }),
    response: z.object({ outcome: z.enum(['saved', 'missing']) }),
    access: { internal: ['settings'] },
  },
  /**
   * The browser UI's model picker (P2-2): the enabled providers' models, listed on the
   * user's action. Read-only: ids, names and local/remote; no keys, no addresses.
   */
  'ai:list-available-models': {
    /** `refresh`: list again now instead of reusing a listing under a minute old. */
    request: z.strictObject({ refresh: z.boolean() }),
    response: z.object({
      defaultModel: modelSelectionSchema.nullable(),
      models: z
        .array(
          z.object({
            providerId: providerIdSchema,
            providerName: z.string().max(MAX_PROVIDER_NAME_LENGTH),
            modelId: modelIdSchema,
            displayName: z.string().max(MAX_MODEL_ID_LENGTH),
            location: z.enum(['local', 'remote']),
          }),
        )
        .max(MAX_PROVIDERS * MAX_MODELS_PER_PROVIDER),
      unavailable: z
        .array(
          z.object({
            providerId: providerIdSchema,
            providerName: z.string().max(MAX_PROVIDER_NAME_LENGTH),
            message: z.string().max(500),
          }),
        )
        .max(MAX_PROVIDERS),
    }),
    access: { chrome: true },
  },
  /**
   * LLM Hub (P2-5, D-131): one hub's configs and their states, read on the user's action
   * (the hub's card in Settings → AI is open). Concurrent reads share one; a read is reused
   * for a second.
   */
  'ai:hub-status': {
    request: z.strictObject({ id: providerIdSchema }),
    response: hubStatusResultSchema,
    access: { internal: ['settings'] },
  },
  /**
   * Asks an LLM Hub to start, stop or restart one of its configs (D-133): Settings (any hub)
   * and the browser UI's picker (enabled hubs only). A start or restart, and a stop while an
   * answer streams from the model, first answer `needs-confirmation` with a one-time
   * `confirmation` token (bound to the sender, hub, config and action, good for a minute);
   * the UI asks the user, and only a call carrying that token is sent to the hub. One action
   * per config per 3 s, and one start or restart per hub address.
   */
  'ai:hub-control': {
    request: z.strictObject({
      id: providerIdSchema,
      configId: z.string().regex(HUB_CONFIG_ID_PATTERN),
      action: z.enum(HUB_ACTIONS),
      confirmation: z.string().regex(HUB_CONFIRMATION_PATTERN).nullable(),
    }),
    response: z.discriminatedUnion('outcome', [
      z.object({ outcome: z.literal('done'), config: hubConfigViewSchema }),
      z.object({
        outcome: z.literal('needs-confirmation'),
        confirmation: z.string().regex(HUB_CONFIRMATION_PATTERN),
        streaming: z.boolean(),
      }),
      z.object({ outcome: z.enum(['too-soon', 'missing']) }),
      z.object({
        outcome: z.literal('refused'),
        reason: z.string().max(MAX_HUB_REASON_LENGTH).nullable(),
      }),
      z.object({ outcome: z.literal('error'), message: z.string().max(500) }),
    ]),
    access: { chrome: true, internal: ['settings'] },
  },
  /** Stops waiting for a started config to become ready (the hub keeps loading it, D-132). */
  'ai:hub-cancel-wait': {
    request: z.strictObject({
      id: providerIdSchema,
      configId: z.string().regex(HUB_CONFIG_ID_PATTERN),
    }),
    response: noResponse,
    access: { chrome: true, internal: ['settings'] },
  },
  /** Forgets a decision, so the site is asked again next time. */
  'permissions:revoke': {
    request: z.strictObject({
      origin: z.string().min(1).max(MAX_PERMISSION_ORIGIN_LENGTH),
      permission: z.enum(SITE_PERMISSIONS),
    }),
    response: noResponse,
    access: { internal: ['settings'] },
  },
  'sidebar:get-state': {
    request: noRequest,
    response: aiSidebarStateSchema,
    access: { chrome: true },
  },
  /** The toolbar button and the sidebar's close button. */
  'sidebar:set-open': {
    request: z.strictObject({ open: z.boolean() }),
    response: noResponse,
    access: { chrome: true },
  },
  /** Persists the width the user dragged the sidebar to. */
  'sidebar:set-width': {
    request: z.strictObject({
      width: z.number().int().min(AI_SIDEBAR_WIDTH.min).max(AI_SIDEBAR_WIDTH.max),
    }),
    response: noResponse,
    access: { chrome: true },
  },
  /**
   * Ask AI on the new-tab page (P2-4, D-125, D-129): the user pressed Enter on a question.
   * Main checks that the sender is the active tab of its focused window and shows
   * dainamo://newtab, and that `expected` is the model the window's chat would use now (the
   * one the page showed; null: none). Then it sends the question to that window's chat and
   * opens the sidebar. When it cannot be sent (`no-model`, `busy`, `full`), the question
   * waits in the sidebar's input; `model-changed` and `too-soon` send nothing and leave it
   * on the page. `status` is the window's status after the call.
   */
  'newtab:ask-ai': {
    request: z.strictObject({
      text: z.string().min(1).max(CHAT_LIMITS.maxInputLength),
      expected: z
        .strictObject({
          providerId: z.string().min(1).max(MAX_PROVIDER_ID_LENGTH),
          modelId: z.string().min(1).max(MAX_MODEL_ID_LENGTH),
        })
        .nullable(),
    }),
    response: z.object({ outcome: z.enum(NEW_TAB_ASK_OUTCOMES), status: newTabAiStatusSchema }),
    access: { internal: ['newtab'] },
  },
  /**
   * Where Ask AI would send a question from this window (its chat's model; null when none is
   * set up), so the page shows the destination before Enter. Read from main's state only:
   * no provider is contacted (D-126).
   */
  'newtab:get-ai-status': {
    request: noRequest,
    response: newTabAiStatusSchema,
    access: { internal: ['newtab'] },
  },
  /**
   * The AI sidebar's chat (P2-2, D-115, D-116): the browser UI only, and always the sender's
   * own window's conversation. A conversation id names it; another window's (or a replaced
   * one's) is refused.
   */
  'chat:get-state': {
    request: noRequest,
    response: chatSnapshotSchema,
    access: { chrome: true },
  },
  'chat:send': {
    request: z.strictObject({
      conversationId: chatConversationIdSchema,
      text: z.string().min(1).max(CHAT_LIMITS.maxInputLength),
      /**
       * The attachments shown with the message (P2-3, P3-2): sent only if they are all still
       * attached and current; otherwise nothing is sent (`page-changed`).
       */
      attachmentIds: z.array(attachmentIdSchema).max(MAX_COMPOSER_ATTACHMENTS).optional(),
    }),
    response: chatSendResponse,
    access: { chrome: true },
  },
  /**
   * "Ask about this page" (P2-3, D-120, D-121): main reads the text of the sender window's
   * active tab (on this user action only) and attaches it to the next message. The browser
   * UI sends no page data: main reads the page itself.
   */
  'chat:attach-page': {
    request: conversationRequest,
    response: pageActionResultSchema,
    access: { chrome: true },
  },
  /**
   * The tab picker's list (P3-2, D-140): the sender window's own tabs, with why one cannot be
   * read and whether it is unloaded. Listing reads no page.
   */
  'chat:list-tabs': {
    request: conversationRequest,
    response: z.object({ tabs: z.array(chatTabChoiceSchema).max(MAX_LISTED_TABS) }),
    access: { chrome: true },
  },
  /**
   * "Add tabs" (P3-2, D-140): main reads the pages of these tabs of the sender window (on
   * this user action only) and attaches each. A tab id not in the sender window is refused.
   * An unloaded tab is loaded only with `load` (the user's "Load and attach"), which names
   * exactly one tab: one click loads one tab.
   */
  'chat:attach-tabs': {
    request: z
      .strictObject({
        conversationId: chatConversationIdSchema,
        tabIds: z.array(tabIdSchema).min(1).max(MAX_PAGES_PER_MESSAGE),
        load: z.boolean(),
      })
      .refine((request) => !request.load || request.tabIds.length === 1, {
        error: 'load names exactly one tab',
      }),
    response: z.object({ results: z.array(tabAttachResultSchema).max(MAX_PAGES_PER_MESSAGE) }),
    access: { chrome: true },
  },
  /**
   * "My open tabs" (P3-2, D-142): attaches the titles and stripped addresses of the sender
   * window's tabs (no page text) to the next message.
   */
  'chat:attach-tab-list': {
    request: conversationRequest,
    response: z.object({ outcome: z.enum(['attached', 'empty']) }),
    access: { chrome: true },
  },
  /**
   * Research (P3-3, D-145 to D-149): answers `text` over the attached pages (two or more, and
   * nothing else), with numbered citations, in one request or one per page and one to combine.
   * Like `chat:send`, every attachment must still be attached and current. At most one start
   * per window per second (`too-soon`).
   */
  'chat:research': {
    request: z.strictObject({
      conversationId: chatConversationIdSchema,
      text: z.string().min(1).max(CHAT_LIMITS.maxInputLength),
      attachmentIds: z
        .array(attachmentIdSchema)
        .min(RESEARCH_LIMITS.minSources)
        .max(RESEARCH_LIMITS.maxSources),
    }),
    response: chatResearchResponse,
    access: { chrome: true },
  },
  /**
   * A citation (or a source in the list) clicked (P3-3, D-148): names the answer and the source
   * number only, never a URL. Main switches to the source's tab if it still shows the page that
   * was read (D-121); otherwise it says the tab moved on (`moved-on`, with what the user
   * attached, to offer opening it).
   */
  'chat:open-citation': {
    request: z.strictObject({
      conversationId: chatConversationIdSchema,
      messageId: chatMessageIdSchema,
      source: sourceNumberSchema,
    }),
    response: citationOpenResultSchema,
    access: { chrome: true },
  },
  /**
   * "Open in a new tab" after a citation's tab moved on (P3-3, D-148): opens the address the
   * user attached for that source (main's record, never model output or a renderer's URL) in a
   * new foreground tab. At most one per window per second (`too-soon`).
   */
  'chat:open-source': {
    request: z.strictObject({
      conversationId: chatConversationIdSchema,
      messageId: chatMessageIdSchema,
      source: sourceNumberSchema,
    }),
    response: z.object({ outcome: z.enum(['opened', 'too-soon']) }),
    access: { chrome: true },
  },
  /** Removes the attachment (the chip's ×). */
  'chat:remove-attachment': {
    request: z.strictObject({
      conversationId: chatConversationIdSchema,
      attachmentId: attachmentIdSchema,
    }),
    response: noResponse,
    access: { chrome: true },
  },
  /** "Summarize this page": attaches the active tab's page and sends a fixed request (D-122). */
  'chat:summarize-page': {
    request: conversationRequest,
    response: pageActionResultSchema,
    access: { chrome: true },
  },
  /**
   * The user's answer to "Send this page's text to <provider>?" (D-122). `remember` is
   * "Don't ask again for <provider>", ignored in private windows.
   */
  'chat:confirm-send': {
    request: z.strictObject({
      conversationId: chatConversationIdSchema,
      confirmationId: z.number().int().positive(),
      remember: z.boolean(),
    }),
    response: chatSendResponse,
    access: { chrome: true },
  },
  'chat:cancel-send': {
    request: z.strictObject({
      conversationId: chatConversationIdSchema,
      confirmationId: z.number().int().positive(),
    }),
    response: noResponse,
    access: { chrome: true },
  },
  /** Stops the streaming answer (Stop, Esc); what arrived is kept. */
  'chat:stop': {
    request: conversationRequest,
    response: noResponse,
    access: { chrome: true },
  },
  /** Answers the last question again (replacing the last answer). */
  'chat:regenerate': {
    request: conversationRequest,
    response: chatResearchResponse,
    access: { chrome: true },
  },
  /** A new, empty conversation for the window (stopping any answer). */
  'chat:new': {
    request: noRequest,
    response: chatSnapshotSchema,
    access: { chrome: true },
  },
  /**
   * Saved conversations (P3-1, D-135 to D-139): a page of the list, newest first, optionally
   * only those whose title or messages contain `query`. Regular windows only: a private
   * window never sees the list (refused).
   */
  'chat:list-conversations': {
    request: z.strictObject({
      query: z.string().max(CONVERSATION_LIMITS.maxSearchLength).optional(),
      after: conversationCursorSchema.optional(),
    }),
    response: conversationListSchema,
    access: { chrome: true },
  },
  /**
   * Opens a saved conversation in the sender's window, replacing its chat (which stays
   * saved). One open in another window moves here, unless an answer is streaming there
   * (D-138). An id that is neither saved nor open in a regular window is refused.
   */
  'chat:open-conversation': {
    request: conversationRequest,
    response: z.object({
      outcome: z.enum(CONVERSATION_OPEN_OUTCOMES),
      snapshot: chatSnapshotSchema,
    }),
    access: { chrome: true },
  },
  /** Renames a saved conversation (the title is cleaned in main; empty is refused). */
  'chat:rename-conversation': {
    request: z.strictObject({
      conversationId: chatConversationIdSchema,
      title: z
        .string()
        .min(1)
        .max(CONVERSATION_LIMITS.maxTitleLength * 4),
    }),
    response: noResponse,
    access: { chrome: true },
  },
  /**
   * Deletes a saved conversation, with its messages and page text. A window that has it open
   * gets a new, empty chat.
   */
  'chat:delete-conversation': {
    request: conversationRequest,
    response: noResponse,
    access: { chrome: true },
  },
  /**
   * The model picker's list. Asking providers for their models is the user's action of
   * opening the picker (D-118); nothing is listed before.
   */
  'chat:list-models': {
    request: noRequest,
    response: chatModelListingSchema,
    access: { chrome: true },
  },
  /** The model for the window's next messages: one the picker listed, or the default. */
  'chat:select-model': {
    request: z.strictObject({
      conversationId: chatConversationIdSchema,
      providerId: z.string().min(1).max(MAX_PROVIDER_ID_LENGTH),
      modelId: z.string().min(1).max(MAX_MODEL_ID_LENGTH),
    }),
    response: chatSnapshotSchema,
    access: { chrome: true },
  },
  /**
   * A link in an answer, clicked: opens in a new foreground tab of the sender's window. Only
   * http(s) URLs, checked again in main (D-117).
   */
  'chat:open-link': {
    request: z.strictObject({ url: z.string().min(1).max(MAX_CHAT_LINK_LENGTH) }),
    response: noResponse,
    access: { chrome: true },
  },
  /**
   * The picker's LLM Hub states (P2-5, D-131): every enabled hub's configs, read while the
   * picker is open (reused for a second; concurrent reads share one).
   */
  'ai:hub-status-all': {
    request: noRequest,
    response: z.object({
      hubs: z
        .array(z.object({ providerId: providerIdSchema, result: hubStatusResultSchema }))
        .max(MAX_PROVIDERS),
    }),
    access: { chrome: true },
  },
  /** "Set up a model": opens Settings → AI. */
  'chat:open-settings': {
    request: noRequest,
    response: noResponse,
    access: { chrome: true },
  },
  /** Copies a message or a code block (the browser UI has no clipboard permission). */
  'chat:copy-text': {
    request: z.strictObject({ text: z.string().min(1).max(MAX_CHAT_MESSAGE_LENGTH) }),
    response: noResponse,
    access: { chrome: true },
  },
  /**
   * AI tab organization (P3-4, D-150 to D-154): the browser UI only, and always the sender's
   * own window's panel. A suggestion starts from the tab strip's menu (main's own menu);
   * these answer the panel. `start` sends what the remote confirmation named; `apply` takes
   * the proposal's id and the user's edits (which groups, their names, a subset of each
   * group's tab numbers), never tab ids. Start and apply need a focused window and are taken
   * at most once a second per window (D-129).
   */
  'tab-organizer:get-state': {
    request: noRequest,
    response: tabOrganizerStateSchema,
    access: { chrome: true },
  },
  'tab-organizer:start': {
    request: z.strictObject({ id: organizerIdSchema, remember: z.boolean() }),
    response: z.object({ outcome: z.enum(TAB_ORGANIZER_START_OUTCOMES) }),
    access: { chrome: true },
  },
  /** Closes the panel: stops a running suggestion, declines a confirmation. */
  'tab-organizer:cancel': {
    request: z.strictObject({ id: organizerIdSchema }),
    response: noResponse,
    access: { chrome: true },
  },
  'tab-organizer:apply': {
    request: z.strictObject({
      id: organizerIdSchema,
      groups: z
        .array(
          z.strictObject({
            index: z
              .number()
              .int()
              .min(0)
              .max(TAB_ORGANIZER_LIMITS.maxGroups - 1),
            name: z.string().max(MAX_TAB_GROUP_NAME_LENGTH * 4),
            tabs: z.array(organizerTabNumber).min(1).max(TAB_ORGANIZER_LIMITS.maxTabs),
          }),
        )
        .min(1)
        .max(TAB_ORGANIZER_LIMITS.maxGroups),
    }),
    response: z.object({ outcome: z.enum(TAB_ORGANIZER_APPLY_OUTCOMES) }),
    access: { chrome: true },
  },
  /**
   * Screen sharing (D18, D-155 to D-159): the browser UI only, and always the sender's own
   * window's picker and tabs. `choose` takes one of the rows main offered for that request
   * (never a desktop source id) and is taken only from the focused window while the asking
   * tab is still shown; `cancel` refuses the request (the page gets NotAllowedError). `stop`
   * ends a tab's shares by reloading its page (Electron cannot stop a capture otherwise).
   */
  'screen-share:get-state': {
    request: noRequest,
    response: screenShareStateSchema,
    access: { chrome: true },
  },
  'screen-share:choose': {
    request: z.strictObject({
      requestId: shareRequestIdSchema,
      sourceId: shareSourceIdSchema,
      audio: z.boolean(),
    }),
    response: z.object({ outcome: z.enum(['shared', 'gone']) }),
    access: { chrome: true },
  },
  'screen-share:cancel': {
    request: z.strictObject({ requestId: shareRequestIdSchema }),
    response: noResponse,
    access: { chrome: true },
  },
  'screen-share:stop': {
    request: tabRequest,
    response: noResponse,
    access: { chrome: true },
  },
  /** macOS: opens System Settings → Privacy & Security → Screen & System Audio Recording. */
  'screen-share:open-system-settings': {
    request: z.strictObject({ requestId: shareRequestIdSchema }),
    response: noResponse,
    access: { chrome: true },
  },
  'search:get-engine': {
    request: noRequest,
    response: searchEngineInfoSchema,
    // The new-tab page describes what Enter will do, like the address bar.
    access: { chrome: true, internal: ['newtab'] },
  },
  /**
   * The strip's drag within a window: `toIndex` is the tab's index after the move. Dropped
   * before a pinned tab it is pinned, after an unpinned one unpinned (D-064). `groupId` is
   * the group the strip showed it in (null: none); main checks it and keeps groups together.
   */
  'tabs:move': {
    request: z.strictObject({
      tabId: tabIdSchema,
      toIndex: z.number().int().min(0),
      groupId: tabGroupIdSchema.nullable().optional(),
    }),
    response: noResponse,
    access: { chrome: true },
  },
  /** Renames, recolours, collapses or expands a group of the sender's window (D-064). */
  'tab-groups:update': {
    request: z.strictObject({
      groupId: tabGroupIdSchema,
      name: z
        .string()
        .max(MAX_TAB_GROUP_NAME_LENGTH * 4)
        .optional(),
      color: z.enum(TAB_GROUP_COLORS).optional(),
      collapsed: z.boolean().optional(),
    }),
    response: noResponse,
    access: { chrome: true },
  },
  /** Drags a group by its chip within the strip: it starts at `toIndex` of the other tabs. */
  'tab-groups:move': {
    request: z.strictObject({ groupId: tabGroupIdSchema, toIndex: z.number().int().min(0) }),
    response: noResponse,
    access: { chrome: true },
  },
  /** A group chip's native menu (rename, colour, ungroup, close, move to a new window). */
  'tab-groups:show-context-menu': {
    request: z.strictObject({ groupId: tabGroupIdSchema }),
    response: noResponse,
    access: { chrome: true },
  },
  /** Where the strip and its items are drawn (D-065), for cross-window drags. */
  'tabs:set-strip-layout': {
    request: tabStripLayoutSchema,
    response: noResponse,
    access: { chrome: true },
  },
  /**
   * A tab (or a group chip) was dragged out of the strip (D-065): main follows the pointer
   * from now on, shows the drop marker in the strip under it, and moves the tab on drop.
   */
  'tabs:drag-detach': {
    request: z.strictObject({ subject: tabDragSubjectSchema }),
    response: noResponse,
    access: { chrome: true },
  },
  /** The pointer was released: main drops the detached drag where the pointer is. */
  'tabs:drag-drop': {
    request: noRequest,
    response: z.enum(['moved', 'new-window', 'window-moved', 'cancelled']),
    access: { chrome: true },
  },
  /** Esc, or the pointer was lost: the detached drag ends without moving anything. */
  'tabs:drag-cancel': { request: noRequest, response: noResponse, access: { chrome: true } },
  /**
   * Whether the pointer is over the sender's own window, not one in front of it: a tab
   * released over the window's bookmarks bar is bookmarked only then (D-075).
   */
  'tabs:drag-over-own-window': {
    request: noRequest,
    response: z.boolean(),
    access: { chrome: true },
  },
  /** The tab's speaker button. */
  'tabs:set-muted': {
    request: z.strictObject({ tabId: tabIdSchema, muted: z.boolean() }),
    response: noResponse,
    access: { chrome: true },
  },
  /**
   * The tab strip's context menu for a tab: main builds and shows it (a native menu) and
   * runs the chosen item itself.
   */
  'tabs:show-context-menu': { request: tabRequest, response: noResponse, access: { chrome: true } },
  /**
   * The find bar's text changed: main searches the tab's page for it (an empty query clears
   * the results). Opening the bar is a command (Cmd/Ctrl+F), not an IPC call.
   */
  'find:set-query': {
    request: z.strictObject({
      tabId: tabIdSchema,
      query: z.string().max(MAX_FIND_QUERY_LENGTH),
    }),
    response: noResponse,
    access: { chrome: true },
  },
  /** Moves to the next or previous match (Enter, Shift+Enter, the bar's arrows). */
  'find:step': {
    request: z.strictObject({ tabId: tabIdSchema, direction: z.enum(FIND_DIRECTIONS) }),
    response: noResponse,
    access: { chrome: true },
  },
  /** Closes the find bar; the active match stays selected and the page gets focus. */
  'find:close': { request: tabRequest, response: noResponse, access: { chrome: true } },
  'layout:set-content-insets': {
    request: contentInsetsSchema,
    response: noResponse,
    access: { chrome: true },
  },
  /** Visits, newest first, optionally filtered by a substring of the URL or title. */
  'history:query': {
    request: z.strictObject({
      text: z.string().max(256).optional(),
      after: historyCursorSchema.optional(),
      limit: z.number().int().min(1).max(MAX_HISTORY_PAGE),
    }),
    response: historyPageSchema,
    access: { internal: ['history'] },
  },
  /**
   * Deletes one row of the history page, however many visits it stands for: from `visitId`
   * back through the visits matching `text`, while they are to the same page and not before
   * `notBefore` (the row's day start).
   */
  'history:delete-entry': {
    request: z.strictObject({
      visitId: rowId,
      notBefore: z.number().int().min(0),
      text: z.string().max(256).optional(),
    }),
    response: noResponse,
    access: { internal: ['history'] },
  },
  /** The time range is measured by the main process's clock. */
  'history:clear': {
    request: z.strictObject({ range: z.enum(HISTORY_CLEAR_RANGES) }),
    response: noResponse,
    access: { internal: ['history'] },
  },
  'bookmarks:list': {
    request: noRequest,
    response: z.array(bookmarkSchema),
    access: { internal: ['bookmarks'] },
  },
  /**
   * The bookmark of the tab's committed page, created first if there is none (the star and
   * Cmd/Ctrl+D). Only http(s) pages can be bookmarked.
   */
  'bookmarks:bookmark-tab': {
    /**
     * `url` is the page the browser UI shows for the tab; main refuses if the tab has
     * committed another page since, so the user never bookmarks a page they did not see.
     */
    request: z.strictObject({ tabId: tabIdSchema, url: z.string().min(1).max(8192) }),
    /** `folderId`: the folder holding the bookmark (the editor's folder picker). */
    response: z.object({ bookmark: bookmarkSchema, created: z.boolean(), folderId: rowId }),
    access: { chrome: true },
  },
  /** Edits a bookmark's title or URL, or a folder's title (roots cannot be renamed). */
  'bookmarks:update': {
    request: z
      .strictObject({
        id: rowId,
        title: z.string().max(MAX_TITLE_LENGTH).optional(),
        /** Must be an http(s) URL; refused for folders. */
        url: z.string().min(1).max(MAX_URL_LENGTH).optional(),
      })
      .refine((changes) => changes.title !== undefined || changes.url !== undefined),
    response: bookmarkNodeSchema,
    access: { chrome: true, internal: ['bookmarks'] },
  },
  /** Removes a bookmark, or a folder with everything in it (the page confirms first). */
  'bookmarks:remove': {
    request: z.strictObject({ id: rowId }),
    response: noResponse,
    access: { chrome: true, internal: ['bookmarks'] },
  },
  /** Whether the calling page is in a private window (the new-tab and downloads pages, D-050). */
  'pages:get-window-kind': {
    request: noRequest,
    response: z.object({ isPrivate: z.boolean() }),
    access: { internal: ['newtab', 'downloads'] },
  },
  /** Every folder, roots first (the bookmarks page's tree, the star's folder picker). */
  'bookmarks:get-folders': {
    request: noRequest,
    response: z.array(bookmarkNodeSchema).max(MAX_BOOKMARK_NODES + 2),
    access: { chrome: true, internal: ['bookmarks'] },
  },
  /** A folder's path and children. Refused for unknown ids and bookmarks. */
  'bookmarks:list-folder': {
    /** `offset`: the position of the first child wanted (pages of `BOOKMARK_LIST_PAGE`). */
    request: z.strictObject({
      folderId: rowId,
      offset: z.number().int().min(0).max(MAX_BOOKMARK_NODES).optional(),
    }),
    response: bookmarkFolderListingSchema,
    access: { internal: ['bookmarks'] },
  },
  /** How many bookmarks and subfolders a folder holds at any depth (delete prompts). */
  'bookmarks:get-contents': {
    request: z.strictObject({ id: rowId }),
    response: z.object({ bookmarks: z.number().int().min(0), folders: z.number().int().min(0) }),
    access: { internal: ['bookmarks'] },
  },
  'bookmarks:create-folder': {
    request: z.strictObject({
      parentId: rowId,
      title: z.string().trim().min(1).max(MAX_BOOKMARK_TITLE_LENGTH),
      index: folderIndex.optional(),
    }),
    response: bookmarkNodeSchema,
    access: { internal: ['bookmarks'] },
  },
  /** Adds a bookmark to a folder; only http(s) URLs. */
  'bookmarks:add': {
    request: z.strictObject({
      parentId: rowId,
      url: z.string().min(1).max(MAX_BOOKMARK_URL_LENGTH),
      title: z.string().max(MAX_BOOKMARK_TITLE_LENGTH),
      index: folderIndex.optional(),
    }),
    response: bookmarkSchema,
    access: { internal: ['bookmarks'] },
  },
  /**
   * Moves a bookmark or folder into folder `parentId` at `index` (clamped). Refused for
   * roots, cycles and moves past the depth limit. From the browser UI (the star's folder
   * picker), the folder becomes the default for new bookmarks (D-054).
   */
  'bookmarks:move': {
    request: z.strictObject({ id: rowId, parentId: rowId, index: folderIndex }),
    response: bookmarkNodeSchema,
    access: { chrome: true, internal: ['bookmarks'] },
  },
  /**
   * A drop on the bookmarks bar or the bookmarks page (D-075): `source` goes into folder
   * `parentId` at `slot`, the gap it was dropped in counted before the move (past the end: the
   * end). A bookmark or folder moves (refused for roots, cycles and moves past the depth
   * limit); a tab or link is bookmarked there. From the browser UI the folder must be the bar
   * or a folder on it; the bookmarks page moves bookmarks only. Answers the moved or new node.
   */
  'bookmarks:drop': {
    request: z.strictObject({
      source: bookmarkDropSourceSchema,
      parentId: rowId,
      slot: folderIndex,
    }),
    response: bookmarkNodeSchema,
    access: { chrome: true, internal: ['bookmarks'] },
  },
  /**
   * A bookmark or folder of the bar or the bookmarks page started being dragged (D-084): main
   * remembers `token` (the drag's per-drag type) as standing for `id` until the drag is
   * dropped, ends or expires, so a drop in another window can move it. One drag per sender.
   */
  'bookmarks:drag-start': {
    request: z.strictObject({ id: rowId, token: bookmarkDragTokenSchema }),
    response: noResponse,
    access: { chrome: true, internal: ['bookmarks'] },
  },
  /**
   * The sender's bookmark drag ended (D-084). `settled`: it was dropped in the sender itself or
   * cancelled, so its token is forgotten at once; otherwise it expires shortly (a drop in
   * another renderer may still be on its way).
   */
  'bookmarks:drag-end': {
    request: z.strictObject({ token: bookmarkDragTokenSchema, settled: z.boolean() }),
    response: noResponse,
    access: { chrome: true, internal: ['bookmarks'] },
  },
  /**
   * A page of a folder's subfolders, each saying whether it has subfolders (the bookmarks page's
   * lazy tree, D-076). Without `parentId`: the two roots. `after`: the id of the last folder
   * loaded (the `next` of the last page); the page continues after where that folder is now.
   */
  'bookmarks:list-subfolders': {
    request: z.strictObject({
      parentId: rowId.optional(),
      after: rowId.optional(),
    }),
    response: bookmarkSubfolderPageSchema,
    access: { internal: ['bookmarks'] },
  },
  /** Saves every bookmark as a Netscape bookmark HTML file where the user picks (D-056). */
  'bookmarks:export-html': {
    request: noRequest,
    response: z.object({
      outcome: z.enum(['exported', 'cancelled']),
      bookmarks: z.number().int().min(0),
    }),
    access: { internal: ['bookmarks'] },
  },
  /** The bookmarks bar's state for this window's browser UI. */
  'bookmarks:get-bar': {
    request: noRequest,
    response: bookmarkBarStateSchema,
    access: { chrome: true },
  },
  /**
   * Opens a bar bookmark (by id; main reads its URL and allows http(s) only) in the active
   * tab or a new tab of the sender's window.
   */
  'bookmarks:open': {
    request: z.strictObject({ id: rowId, disposition: openDispositionSchema }),
    response: noResponse,
    access: { chrome: true },
  },
  /** Shows a bar folder's contents as a native menu at `anchor` (browser UI CSS px). */
  'bookmarks:show-folder-menu': {
    request: z.strictObject({ id: rowId, anchor: menuAnchor }),
    response: noResponse,
    access: { chrome: true },
  },
  /** Shows the bar items from `fromIndex` on (those that did not fit) as a native menu. */
  'bookmarks:show-bar-overflow': {
    request: z.strictObject({ fromIndex: folderIndex, anchor: menuAnchor }),
    response: noResponse,
    access: { chrome: true },
  },
  /**
   * A bar item's right-click menu (open, edit, delete); main runs its items. `anchor` (from the
   * keyboard: Shift+F10 or the context-menu key) puts it below the item instead of the pointer.
   */
  'bookmarks:show-context-menu': {
    request: z.strictObject({ id: rowId, anchor: menuAnchor.optional() }),
    response: noResponse,
    access: { chrome: true },
  },
  /**
   * Opens an http(s) link from an internal page (a history or bookmark entry) in the page's
   * own tab or a new one, so links never rely on raw hrefs (docs/security.md).
   */
  'pages:open-url': {
    request: z.strictObject({
      url: z.string().min(1).max(MAX_URL_LENGTH),
      disposition: openDispositionSchema,
    }),
    response: noResponse,
    // Settings links to the project (About).
    access: { internal: ['history', 'bookmarks', 'newtab', 'settings'] },
  },
  /**
   * Navigates the new-tab page's own tab to its Web input: a URL or a search, classified by
   * the main process exactly like `tabs:navigate` (unopenable URLs are refused; typed
   * external links open their app).
   */
  'newtab:navigate': {
    request: z.strictObject({ input: z.string().min(1).max(MAX_URL_LENGTH) }),
    response: noResponse,
    access: { internal: ['newtab'] },
  },
  /** Settings shares the new-tab page's customization (its New tab section, D-025). */
  'newtab:get-preferences': {
    request: noRequest,
    response: newTabPreferencesSchema,
    access: { internal: ['newtab', 'settings'] },
  },
  /** Only the new-tab section toggles. */
  'newtab:set-preference': {
    request: z.strictObject({ key: z.enum(NEW_TAB_PREFERENCE_KEYS), value: z.boolean() }),
    response: newTabPreferencesSchema,
    access: { internal: ['newtab', 'settings'] },
  },
  /**
   * Asks the user for an image in a native file dialog opened by main (the page never names
   * a path), copies it into the profile and shows it. `outcome` says why nothing changed.
   */
  'newtab:choose-wallpaper': {
    request: noRequest,
    response: z.object({
      outcome: z.enum(['chosen', 'cancelled', 'too-large', 'unsupported']),
      preferences: newTabPreferencesSchema,
    }),
    access: { internal: ['newtab', 'settings'] },
  },
  /** Deletes the wallpaper image from the profile. */
  'newtab:remove-wallpaper': {
    request: noRequest,
    response: newTabPreferencesSchema,
    access: { internal: ['newtab', 'settings'] },
  },
  /** Shortcuts in display order. */
  'shortcuts:list': {
    request: noRequest,
    response: z.array(shortcutSchema),
    access: { internal: ['newtab'] },
  },
  /** `url` is what the user typed (`github.com` is fine); only web pages are accepted. */
  'shortcuts:add': {
    request: z.strictObject({
      url: z.string().min(1).max(MAX_SHORTCUT_URL_LENGTH),
      title: z.string().max(MAX_SHORTCUT_TITLE_LENGTH),
    }),
    response: shortcutSchema,
    access: { internal: ['newtab'] },
  },
  'shortcuts:update': {
    request: z
      .strictObject({
        id: rowId,
        url: z.string().min(1).max(MAX_SHORTCUT_URL_LENGTH).optional(),
        title: z.string().max(MAX_SHORTCUT_TITLE_LENGTH).optional(),
      })
      .refine((changes) => changes.title !== undefined || changes.url !== undefined),
    response: shortcutSchema,
    access: { internal: ['newtab'] },
  },
  'shortcuts:remove': {
    request: z.strictObject({ id: rowId }),
    response: noResponse,
    access: { internal: ['newtab'] },
  },
  /** Moves a shortcut to `toIndex` and returns the new order. */
  'shortcuts:move': {
    request: z.strictObject({ id: rowId, toIndex: z.number().int().min(0).max(MAX_SHORTCUTS) }),
    response: z.array(shortcutSchema),
    access: { internal: ['newtab'] },
  },
  /** Every setting, for dainamo://settings. */
  'settings:get-all': {
    request: noRequest,
    response: settingsSchema,
    access: { internal: ['settings'] },
  },
  /**
   * Validates `value` with the key's own schema in main (an invalid value is refused and
   * nothing is stored) and resolves to every setting afterwards.
   */
  'settings:set': {
    request: z.strictObject({ key: z.enum(PAGE_SETTABLE_SETTING_KEYS), value: z.unknown() }),
    response: settingsSchema,
    access: { internal: ['settings'] },
  },
  /** Back to the default (e.g. the system Downloads folder). */
  'settings:reset': {
    request: z.strictObject({ key: z.enum(SETTING_KEYS) }),
    response: settingsSchema,
    access: { internal: ['settings'] },
  },
  /**
   * Asks the user for a downloads folder in a native dialog opened by main (the page never
   * names a path) and stores it.
   */
  'settings:choose-download-directory': {
    request: noRequest,
    response: z.object({ outcome: z.enum(['chosen', 'cancelled']), settings: settingsSchema }),
    access: { internal: ['settings'] },
  },
  'settings:clear-browsing-data': {
    request: clearBrowsingDataSchema,
    response: noResponse,
    access: { internal: ['settings'] },
  },
  /** Browsers on this computer with bookmarks or history to import (read on request). */
  'import:list-browsers': {
    request: noRequest,
    response: z.array(importBrowserSchema).max(IMPORT_BROWSERS.length),
    access: { internal: ['settings'] },
  },
  /**
   * Imports bookmarks and/or history from a listed browser profile (by id, never a path) or,
   * for `html`, from a bookmark file the user picks in a native dialog opened by main.
   * Resolves when the import is over; progress arrives as `import:progress` (D-069 to D-074).
   */
  'import:start': {
    request: z
      .strictObject({
        source: z.enum(IMPORT_SOURCES),
        profile: z.string().min(1).max(64).optional(),
        bookmarks: z.boolean(),
        history: z.boolean(),
      })
      .refine((request) => request.bookmarks || request.history, 'nothing to import')
      .refine(
        (request) => (request.source === 'html') === (request.profile === undefined),
        'a browser needs a profile; a file has none',
      )
      .refine((request) => request.source !== 'html' || !request.history, 'files hold no history'),
    response: importResultSchema,
    access: { internal: ['settings'] },
  },
  /**
   * The running import, if any. The asking page then also receives its `import:progress`
   * and `import:finished` (a page reloaded or opened during an import can cancel it).
   */
  'import:state': {
    request: noRequest,
    response: importStateSchema,
    access: { internal: ['settings'] },
  },
  /** Stops the running import (what was saved stays). */
  'import:cancel': {
    request: noRequest,
    response: noResponse,
    access: { internal: ['settings'] },
  },
  'default-browser:get-status': {
    request: noRequest,
    response: defaultBrowserStatusSchema,
    access: { internal: ['settings'] },
  },
  /**
   * Registers Dainamo for http and https links (macOS asks the user to confirm). Refused in
   * development runs. Resolves to the status afterwards.
   */
  'default-browser:make-default': {
    request: noRequest,
    response: defaultBrowserStatusSchema,
    access: { internal: ['settings'] },
  },
  /** The downloads list, newest first (at most 500). */
  'downloads:list': {
    request: noRequest,
    response: z.array(downloadSchema),
    access: { internal: ['downloads'] },
  },
  /** Refused (invalid-request) for unknown ids and downloads that have finished. */
  'downloads:cancel': {
    request: downloadRequest,
    response: noResponse,
    access: { internal: ['downloads'] },
  },
  'downloads:pause': {
    request: downloadRequest,
    response: noResponse,
    access: { internal: ['downloads'] },
  },
  'downloads:resume': {
    request: downloadRequest,
    response: noResponse,
    access: { internal: ['downloads'] },
  },
  /**
   * Shows a completed download's file in the OS file manager. Main uses the path it stored
   * for that id; a page never names a path. `missing` when the file is gone.
   */
  'downloads:show-in-folder': {
    request: downloadRequest,
    response: z.enum(['shown', 'missing']),
    access: { internal: ['downloads'] },
  },
  /** Removes a finished download from the list (the file stays). */
  'downloads:remove': {
    request: downloadRequest,
    response: noResponse,
    access: { internal: ['downloads'] },
  },
  /** Removes every finished download from the list (the files stay). */
  'downloads:clear': {
    request: noRequest,
    response: noResponse,
    access: { internal: ['downloads'] },
  },
  'downloads:get-summary': {
    request: noRequest,
    response: downloadSummarySchema,
    access: { chrome: true },
  },
  /** Shows the window's downloads page (activating an open one), from the toolbar button. */
  'downloads:show-page': {
    request: noRequest,
    response: noResponse,
    access: { chrome: true },
  },
  /**
   * Address-bar suggestions for `text` typed in tab `tabId`'s address bar (history,
   * bookmarks, this window's other tabs, and what was typed). Main keeps the result as the
   * window's latest, so `suggestions:open` can resolve a row by index. `allowInline`: the
   * user is typing forward at the end, so row 0 may complete the text inline.
   */
  'suggestions:query': {
    request: z.strictObject({
      requestId: suggestionRequestId,
      tabId: tabIdSchema,
      text: z.string().min(1).max(MAX_SUGGESTION_QUERY_LENGTH),
      allowInline: z.boolean(),
    }),
    response: suggestionsResultSchema,
    access: { chrome: true },
  },
  /**
   * Opens row `index` of the window's latest result `requestId` in tab `tabId` (a tab of the
   * sender's window): main re-validates its URL with the navigation policy, or switches to
   * the row's tab. Refused when the result is no longer the latest.
   */
  'suggestions:open': {
    request: z.strictObject({
      requestId: suggestionRequestId,
      tabId: tabIdSchema,
      index: suggestionIndex,
    }),
    response: z.enum(['navigated', 'switched']),
    access: { chrome: true },
  },
  /** Deletes a history row's page from history (Shift+Delete, the row's remove button). */
  'suggestions:remove': {
    request: z.strictObject({ requestId: suggestionRequestId, index: suggestionIndex }),
    response: noResponse,
    access: { chrome: true },
  },
  /**
   * Shows the dropdown overlay under the address bar (`anchor`, in the browser UI's CSS px)
   * with the latest result's rows, row `selected` highlighted (-1: none).
   */
  'suggestions:show-overlay': {
    request: z.strictObject({
      requestId: suggestionRequestId,
      selected: z
        .number()
        .int()
        .min(-1)
        .max(MAX_SUGGESTIONS - 1),
      anchor: z.strictObject({
        x: anchorCoordinate,
        y: anchorCoordinate,
        width: anchorCoordinate,
        height: anchorCoordinate,
      }),
    }),
    response: noResponse,
    access: { chrome: true },
  },
  'suggestions:hide-overlay': {
    request: noRequest,
    response: noResponse,
    access: { chrome: true },
  },
  /** The overlay's rows when it (re)loads; null while the dropdown is closed. */
  'suggestions:overlay-get-state': {
    request: noRequest,
    response: suggestionOverlayStateSchema.nullable(),
    access: { suggestions: true },
  },
  /**
   * A click in the overlay (open the row, or remove it): main checks it against what the
   * overlay shows and hands it to the browser UI, which acts as for the keyboard.
   */
  'suggestions:overlay-pointer': {
    request: suggestionPointerSchema,
    response: noResponse,
    access: { suggestions: true },
  },
} as const satisfies Record<string, InvokeSpec>

export const eventContract = {
  'window:state-changed': {
    payload: windowStateSchema,
    access: { chrome: true },
  },
  'tabs:state-changed': {
    payload: tabsSnapshotSchema,
    access: { chrome: true },
  },
  /** Where a detached tab drag would drop in this window's strip (D-065); null: nowhere. */
  'tabs:drag-marker': {
    payload: z.strictObject({ x: z.number().nullable() }),
    access: { chrome: true },
  },
  /**
   * Whether this window is the topmost window under the pointer during its detached tab drag
   * (D-086): its bookmarks bar shows a drop marker only then.
   */
  'tabs:drag-over-own-window-changed': {
    payload: z.strictObject({ over: z.boolean() }),
    access: { chrome: true },
  },
  /** Main ended this window's detached drag (dropped, cancelled, or a window closed). */
  'tabs:drag-ended': {
    payload: z.strictObject({}),
    access: { chrome: true },
  },
  /** "Rename group" (or a new group): the browser UI shows the group's name editor. */
  'tab-groups:edit': {
    payload: z.strictObject({ groupId: tabGroupIdSchema }),
    access: { chrome: true },
  },
  /** The browser UI should focus and select the address bar (e.g. a new tab opened). */
  'browser:focus-address-bar': {
    payload: z.strictObject({}),
    access: { chrome: true },
  },
  /** Focus the bookmarks bar's first item (the focus-bookmarks-bar command, D-077). */
  'browser:focus-bookmarks-bar': {
    payload: z.strictObject({}),
    access: { chrome: true },
  },
  /** Focus and select the find bar's input of `tabId` (Cmd/Ctrl+F opened or re-focused it). */
  'browser:focus-find-bar': {
    payload: z.strictObject({ tabId: tabIdSchema }),
    access: { chrome: true },
  },
  /**
   * Bookmark the tab (the window's active tab when the command ran) and show its bookmark
   * editor: Cmd/Ctrl+D from the app menu.
   */
  'browser:edit-bookmark': {
    payload: z.strictObject({ tabId: tabIdSchema }),
    access: { chrome: true },
  },
  /** The bookmarks bar changed (bookmarks edited anywhere, or shown or hidden). */
  'bookmarks:bar-changed': {
    payload: bookmarkBarStateSchema,
    access: { chrome: true },
  },
  /** "Edit…" in a bar item's context menu: the browser UI shows its editor for the item. */
  'bookmarks:edit-request': {
    payload: z.strictObject({
      id: rowId,
      kind: z.enum(['folder', 'url']),
      title: z.string(),
      url: z.string(),
    }),
    access: { chrome: true },
  },
  /** How far the running import is (sent to the pages that started or followed it). */
  'import:progress': {
    payload: importProgressSchema,
    access: { internal: ['settings'] },
  },
  /** The import ended, with its result (sent to the pages that started or followed it). */
  'import:finished': {
    payload: importFinishedSchema,
    access: { internal: ['settings'] },
  },
  /** Settings changed (from any page or window): open settings pages stay in sync. */
  'settings:changed': {
    payload: settingsSchema,
    access: { internal: ['settings'] },
  },
  /** The search engine changed: the address bar's hint follows at once. */
  'search:engine-changed': {
    payload: searchEngineInfoSchema,
    access: { chrome: true },
  },
  /** A download changed, or the list was edited (from any downloads page). */
  'downloads:changed': {
    payload: downloadEventSchema,
    access: { internal: ['downloads'] },
  },
  /** Overall download progress changed (the toolbar's downloads button). */
  'downloads:summary-changed': {
    payload: downloadSummarySchema,
    access: { chrome: true },
  },
  /** A tab's shield changed: its page, its blocked count, the setting or its site's exception. */
  'adblock:tab-state-changed': {
    payload: adblockTabStateSchema,
    access: { chrome: true },
  },
  /** A tab's password manager state changed: its page, its logins or its offer (D17). */
  'passwords:tab-state-changed': {
    payload: loginTabStateSchema,
    access: { chrome: true },
  },
  /** Saved logins or the "Never saved" list changed. */
  'passwords:changed': {
    payload: z.strictObject({}),
    access: { internal: ['passwords'] },
  },
  /** Model providers, a key or the default model changed (P2-1): settings pages refresh. */
  'ai:providers-changed': {
    payload: providersStateSchema,
    access: { internal: ['settings'] },
  },
  /**
   * The model list may have changed: a provider was added, removed, enabled, disabled,
   * re-pointed or re-keyed, or the default changed (not on a rename). A listener updates what
   * it shows from the default it already has and re-lists only when the user opens the
   * picker: never automatically, as listing contacts the providers.
   */
  'ai:models-changed': {
    payload: z.strictObject({}),
    access: { chrome: true },
  },
  /**
   * An LLM Hub config's state changed through Dainamo (P2-5): a start, stop or restart, or a
   * step or the end of the wait after a start (D-132). Never sent without such an action.
   */
  'ai:hub-changed': {
    payload: z.object({ providerId: providerIdSchema, config: hubConfigViewSchema }),
    access: { chrome: true, internal: ['settings'] },
  },
  /** The AI sidebar was opened, closed or resized (from any window, or a shortcut). */
  'sidebar:state-changed': {
    payload: aiSidebarStateSchema,
    access: { chrome: true },
  },
  /** The window's chat changed: a message, an answer's end, the model (P2-2). */
  'chat:state-changed': {
    payload: chatSnapshotSchema,
    access: { chrome: true },
  },
  /** Text for the streaming answer, coalesced by main (at most one event per 50 ms, D-116). */
  'chat:delta': {
    payload: chatDeltaSchema,
    access: { chrome: true },
  },
  /**
   * The sidebar shortcut asks for the chat's input (D-118). From Ask AI on the new-tab page
   * (D-125): `draft`, a question that could not be sent, waits in the input; `open`, the
   * sidebar opens in this window only, without changing the saved setting (private windows,
   * D-128).
   */
  'chat:focus-input': {
    payload: z.strictObject({
      draft: z.string().min(1).max(CHAT_LIMITS.maxInputLength).optional(),
      open: z.literal(true).optional(),
    }),
    access: { chrome: true },
  },
  /**
   * The saved conversations changed (one was saved, renamed or deleted, or saving was turned
   * on or off): an open list reads its page again (P3-1). Regular windows only.
   */
  'chat:conversations-changed': {
    payload: z.strictObject({}),
    access: { chrome: true },
  },
  /** How a page action from the context menu ended, when the sidebar should say so (P2-3). */
  'chat:notice': {
    payload: pageActionResultSchema,
    access: { chrome: true },
  },
  /** The window's tab organizer panel changed (P3-4). */
  'tab-organizer:state-changed': {
    payload: tabOrganizerStateSchema,
    access: { chrome: true },
  },
  /** The window's screen-sharing picker or sharing tabs changed (D18). */
  'screen-share:state-changed': {
    payload: screenShareStateSchema,
    access: { chrome: true },
  },
  /** The user clicked a dropdown row (relayed from the overlay). */
  'suggestions:pointer': {
    payload: suggestionPointerSchema,
    access: { chrome: true },
  },
  /**
   * Main closed the dropdown: the page or another app got the focus, the window was resized
   * or its active tab changed.
   */
  'suggestions:dismissed': {
    payload: z.strictObject({}),
    access: { chrome: true },
  },
  /** The rows the overlay shows (sent to the overlay only). */
  'suggestions:overlay-state': {
    payload: suggestionOverlayStateSchema,
    access: { suggestions: true },
  },
} as const satisfies Record<string, EventSpec>

export interface InvokeSpec {
  readonly request: z.ZodType
  readonly response: z.ZodType
  readonly access: SurfaceAccess
}

export interface EventSpec {
  readonly payload: z.ZodType
  readonly access: SurfaceAccess
}

export type InvokeChannel = keyof typeof invokeContract
export type EventChannel = keyof typeof eventContract
export type InvokeRequest<C extends InvokeChannel> = z.input<(typeof invokeContract)[C]['request']>
export type InvokeResponse<C extends InvokeChannel> = z.output<
  (typeof invokeContract)[C]['response']
>
export type EventPayload<C extends EventChannel> = z.output<(typeof eventContract)[C]['payload']>

export type AppInfo = z.output<typeof appInfoSchema>
export type WindowState = z.output<typeof windowStateSchema>
export type DefaultBrowserStatus = z.output<typeof defaultBrowserStatusSchema>
export type TabId = z.output<typeof tabIdSchema>
export type TabState = z.output<typeof tabStateSchema>
export type TabsSnapshot = z.output<typeof tabsSnapshotSchema>
export type TabGroupId = z.output<typeof tabGroupIdSchema>
export type TabGroupState = z.output<typeof tabGroupStateSchema>
export type TabStripLayout = z.output<typeof tabStripLayoutSchema>
export type TabDragSubject = z.output<typeof tabDragSubjectSchema>
export type TabDropOutcome = InvokeResponse<'tabs:drag-drop'>
export type MutedSite = z.output<typeof mutedSiteSchema>
export type AdblockTabState = z.output<typeof adblockTabStateSchema>
export type AdblockException = z.output<typeof adblockExceptionSchema>
export type AdblockListsState = z.output<typeof adblockListsStateSchema>
export type LoginTabState = z.output<typeof loginTabStateSchema>
export type LoginOffer = NonNullable<LoginTabState['offer']>
export type LoginSummaryState = z.output<typeof loginSummarySchema>
export type PasswordsStatus = z.output<typeof passwordsStatusSchema>
export type ProviderView = z.output<typeof providerViewSchema>
export type ProvidersState = z.output<typeof providersStateSchema>
export type ModelSelectionState = z.output<typeof modelSelectionSchema>
export type ModelView = z.output<typeof modelViewSchema>
export type AddProviderResult = InvokeResponse<'ai:add-provider'>
export type UpdateProviderResult = InvokeResponse<'ai:update-provider'>
export type SetKeyResult = InvokeResponse<'ai:set-key'>
export type ListModelsResult = InvokeResponse<'ai:list-models'>
export type AvailableModels = InvokeResponse<'ai:list-available-models'>
export type HubStatusResult = InvokeResponse<'ai:hub-status'>
export type HubControlResponse = InvokeResponse<'ai:hub-control'>
export type HubChangedEvent = EventPayload<'ai:hub-changed'>
export type HubStatusAll = InvokeResponse<'ai:hub-status-all'>
export type LoginAccounts = InvokeResponse<'passwords:accounts'>
export type LoginRevealOutcome = InvokeResponse<'passwords:reveal'>
export type LoginImportOutcome = InvokeResponse<'passwords:import'>
export type LoginExportOutcome = InvokeResponse<'passwords:export'>
export type ContentInsets = z.output<typeof contentInsetsSchema>
export type SearchEngineInfo = z.output<typeof searchEngineInfoSchema>
export type TabLoadError = NonNullable<TabState['error']>
export type ExternalRequest = NonNullable<TabState['externalRequest']>
export type PermissionRequest = NonNullable<TabState['permissionRequest']>
export type AuthRequest = NonNullable<TabState['authRequest']>
export type AuthCredentials = NonNullable<InvokeRequest<'auth:resolve-request'>['credentials']>
export type FindState = z.output<typeof findStateSchema>
export type ZoomDirection = InvokeRequest<'tabs:zoom'>['direction']
export type AiSidebarState = z.output<typeof aiSidebarStateSchema>
export type ChatModel = z.output<typeof chatModelSchema>
export type ChatMessageState = z.output<typeof chatMessageSchema>
export type ChatSnapshot = z.output<typeof chatSnapshotSchema>
export type ChatDelta = z.output<typeof chatDeltaSchema>
export type ChatModelListing = z.output<typeof chatModelListingSchema>
export type ChatAttachment = z.output<typeof chatAttachmentSchema>
export type ChatMessageAttachment = z.output<typeof chatMessageAttachmentSchema>
export type ChatConfirmation = z.output<typeof chatConfirmationSchema>
export type ChatResearch = z.output<typeof chatResearchSchema>
export type CitationOpenResult = z.output<typeof citationOpenResultSchema>
export type ChatTabChoice = z.output<typeof chatTabChoiceSchema>
export type TabAttachResult = z.output<typeof tabAttachResultSchema>
export type ConversationSummary = z.output<typeof conversationSummarySchema>
export type ConversationList = z.output<typeof conversationListSchema>
export type ConversationCursor = z.output<typeof conversationCursorSchema>
export type ConversationOpenOutcome = (typeof CONVERSATION_OPEN_OUTCOMES)[number]
export type PageActionResult = z.output<typeof pageActionResultSchema>
export type TabOrganizerState = z.output<typeof tabOrganizerStateSchema>
export type ScreenShareState = z.output<typeof screenShareStateSchema>
export type ScreenSharePicker = z.output<typeof screenSharePickerSchema>
export type ScreenShareSource = z.output<typeof shareSourceSchema>
export type ActiveShare = z.output<typeof activeShareSchema>
export type CapturedTab = z.output<typeof capturedTabSchema>
export type TabOrganizerModel = z.output<typeof organizerModelSchema>
export type TabOrganizerGroup = z.output<typeof organizerGroupSchema>
export type TabOrganizerEdits = InvokeRequest<'tab-organizer:apply'>['groups']
export type HistoryEntry = z.output<typeof historyEntrySchema>
export type HistoryCursor = z.output<typeof historyCursorSchema>
export type HistoryPage = z.output<typeof historyPageSchema>
export type Bookmark = z.output<typeof bookmarkSchema>
export type BookmarkNode = z.output<typeof bookmarkNodeSchema>
export type BookmarkFolderListing = z.output<typeof bookmarkFolderListingSchema>
export type BookmarkBarItem = z.output<typeof bookmarkBarItemSchema>
export type BookmarkTreeFolder = z.output<typeof bookmarkTreeFolderSchema>
export type BookmarkSubfolderPage = z.output<typeof bookmarkSubfolderPageSchema>
export type BookmarkDropSource = z.output<typeof bookmarkDropSourceSchema>
export type BookmarkBarState = z.output<typeof bookmarkBarStateSchema>
export type BookmarkExportOutcome = InvokeResponse<'bookmarks:export-html'>
export type ImportBrowserInfo = z.output<typeof importBrowserSchema>
export type ImportResult = z.output<typeof importResultSchema>
export type BookmarkImportPart = z.output<typeof bookmarkImportPartSchema>
export type HistoryImportPart = z.output<typeof historyImportPartSchema>
export type ImportProgress = z.output<typeof importProgressSchema>
export type ImportState = z.output<typeof importStateSchema>
export type ImportFinished = z.output<typeof importFinishedSchema>
export type BookmarkEditRequest = EventPayload<'bookmarks:edit-request'>
export type OpenDisposition = z.output<typeof openDispositionSchema>
export type Shortcut = z.output<typeof shortcutSchema>
export type NewTabPreferences = z.output<typeof newTabPreferencesSchema>
export type NewTabPreferenceKey = (typeof NEW_TAB_PREFERENCE_KEYS)[number]
export type WallpaperOutcome = InvokeResponse<'newtab:choose-wallpaper'>['outcome']
/** What Ask AI on the new-tab page would use (D-126). */
export type NewTabAiStatus = InvokeResponse<'newtab:get-ai-status'>
export type PageSettableSettingKey = (typeof PAGE_SETTABLE_SETTING_KEYS)[number]
export type ClearBrowsingDataRequest = z.output<typeof clearBrowsingDataSchema>
export type Download = z.output<typeof downloadSchema>
export type DownloadState = z.output<typeof downloadStateSchema>
export type DownloadEvent = z.output<typeof downloadEventSchema>
export type DownloadSummary = z.output<typeof downloadSummarySchema>
export type ShowInFolderOutcome = InvokeResponse<'downloads:show-in-folder'>
export type SuggestionRowState = z.output<typeof suggestionRowSchema>
export type SuggestionsResult = z.output<typeof suggestionsResultSchema>
export type SuggestionOverlayState = z.output<typeof suggestionOverlayStateSchema>
export type SuggestionPointer = z.output<typeof suggestionPointerSchema>
export type SuggestionAnchor = InvokeRequest<'suggestions:show-overlay'>['anchor']
export type SuggestionOpenOutcome = InvokeResponse<'suggestions:open'>
export type DownloadDirectoryOutcome =
  InvokeResponse<'settings:choose-download-directory'>['outcome']
