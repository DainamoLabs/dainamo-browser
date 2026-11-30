import { z } from 'zod'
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
  'tabs:reload': { request: tabRequest, response: noResponse, access: { chrome: true } },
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
