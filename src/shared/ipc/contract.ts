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

const noRequest = z.undefined()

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
} as const satisfies Record<string, InvokeSpec>

export const eventContract = {
  'window:state-changed': {
    payload: windowStateSchema,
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
