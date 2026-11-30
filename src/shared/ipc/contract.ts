import { z } from 'zod'
import { HISTORY_CLEAR_RANGES, MAX_HISTORY_PAGE } from '../history'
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
})

export const tabIdSchema = z.number().int().positive()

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
})

export const tabsSnapshotSchema = z.object({
  tabs: z.array(tabStateSchema),
  activeTabId: tabIdSchema.nullable(),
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

/** Where an internal page opens a link: in its own tab, or a new (background) tab. */
export const openDispositionSchema = z.enum(['current', 'new-tab', 'background-tab'])

const noRequest = z.undefined()
const noResponse = z.void()
const tabRequest = z.strictObject({ tabId: tabIdSchema })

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
  'search:get-engine': {
    request: noRequest,
    response: searchEngineInfoSchema,
    access: { chrome: true },
  },
  'tabs:move': {
    request: z.strictObject({ tabId: tabIdSchema, toIndex: z.number().int().min(0) }),
    response: noResponse,
    access: { chrome: true },
  },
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
    response: z.object({ bookmark: bookmarkSchema, created: z.boolean() }),
    access: { chrome: true },
  },
  'bookmarks:update': {
    request: z
      .strictObject({
        id: rowId,
        title: z.string().max(MAX_TITLE_LENGTH).optional(),
        /** Must be an http(s) URL. */
        url: z.string().min(1).max(MAX_URL_LENGTH).optional(),
      })
      .refine((changes) => changes.title !== undefined || changes.url !== undefined),
    response: bookmarkSchema,
    access: { chrome: true, internal: ['bookmarks'] },
  },
  'bookmarks:remove': {
    request: z.strictObject({ id: rowId }),
    response: noResponse,
    access: { chrome: true, internal: ['bookmarks'] },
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
    access: { internal: ['history', 'bookmarks'] },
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
  /** The browser UI should focus and select the address bar (e.g. a new tab opened). */
  'browser:focus-address-bar': {
    payload: z.strictObject({}),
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
export type TabId = z.output<typeof tabIdSchema>
export type TabState = z.output<typeof tabStateSchema>
export type TabsSnapshot = z.output<typeof tabsSnapshotSchema>
export type ContentInsets = z.output<typeof contentInsetsSchema>
export type SearchEngineInfo = z.output<typeof searchEngineInfoSchema>
export type TabLoadError = NonNullable<TabState['error']>
export type ExternalRequest = NonNullable<TabState['externalRequest']>
export type HistoryEntry = z.output<typeof historyEntrySchema>
export type HistoryCursor = z.output<typeof historyCursorSchema>
export type HistoryPage = z.output<typeof historyPageSchema>
export type Bookmark = z.output<typeof bookmarkSchema>
export type OpenDisposition = z.output<typeof openDispositionSchema>
