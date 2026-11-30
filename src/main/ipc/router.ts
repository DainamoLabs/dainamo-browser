import {
  eventContract,
  invokeContract,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type InvokeRequest,
  type InvokeResponse,
} from '@shared/ipc/contract'
import type { IpcErrorCode, IpcResult } from '@shared/ipc/result'
import { describeSurface, isSurfaceAllowed, type Surface } from '@shared/ipc/surface'
import type { IpcSenderInfo } from './surface-resolver'

/** Subset of Electron's `ipcMain` the router uses, so it can be tested without Electron. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: IpcSenderInfo, ...args: unknown[]) => unknown): void
  removeHandler(channel: string): void
}

export interface EventTarget {
  readonly id: number
  isDestroyed(): boolean
  send(channel: string, payload: unknown): void
}

export interface RouterLogger {
  warn(message: string, context?: unknown): void
  error(message: string, context?: unknown): void
}

export interface HandlerContext {
  readonly surface: Surface
  readonly senderId: number
}

export type InvokeHandler<C extends InvokeChannel> = (
  request: InvokeRequest<C>,
  context: HandlerContext,
) => InvokeResponse<C> | Promise<InvokeResponse<C>>

export interface IpcRouter {
  handle<C extends InvokeChannel>(channel: C, handler: InvokeHandler<C>): void
  /** Sends an event to a renderer whose surface is allowed to receive it. */
  emit<C extends EventChannel>(
    target: EventTarget,
    targetSurface: Surface,
    channel: C,
    payload: EventPayload<C>,
  ): void
  dispose(): void
}

export interface RouterOptions {
  readonly ipcMain: IpcMainLike
  readonly resolveSurface: (event: IpcSenderInfo) => Surface | null
  readonly log: RouterLogger
}

/** Thrown by handlers to reject a call with a specific, user-safe error. */
export class IpcRejection extends Error {
  constructor(
    readonly code: IpcErrorCode,
    message: string,
  ) {
    super(message)
  }
}

/**
 * Registers invoke handlers behind the sender policy and request validation
 * (docs/architecture.md, "IPC"). Every response is an `IpcResult` envelope.
 */
export function createIpcRouter(options: RouterOptions): IpcRouter {
  const registered = new Set<InvokeChannel>()

  async function dispatch<C extends InvokeChannel>(
    channel: C,
    handler: InvokeHandler<C>,
    event: IpcSenderInfo,
    args: unknown[],
  ): Promise<IpcResult<InvokeResponse<C>>> {
    try {
      const surface = options.resolveSurface(event)
      const spec = invokeContract[channel]
      if (surface === null || !isSurfaceAllowed(spec.access, surface)) {
        throw new IpcRejection('forbidden', `${channel} is not available to this caller`)
      }
      if (args.length > 1) {
        throw new IpcRejection('invalid-request', `${channel} takes at most one argument`)
      }
      const parsed = spec.request.safeParse(args[0])
      if (!parsed.success) {
        throw new IpcRejection('invalid-request', `${channel} request failed validation`)
      }
      const value = await handler(parsed.data as InvokeRequest<C>, {
        surface,
        senderId: event.sender.id,
      })
      return { ok: true, value }
    } catch (error) {
      if (error instanceof IpcRejection) {
        options.log.warn(`rejected ${channel}: ${error.message}`, {
          senderId: event.sender.id,
          frameUrl: event.senderFrame?.url,
        })
        return { ok: false, error: { code: error.code, message: error.message } }
      }
      options.log.error(`handler for ${channel} failed`, error)
      return { ok: false, error: { code: 'internal', message: `${channel} failed` } }
    }
  }

  return {
    handle(channel, handler) {
      if (registered.has(channel)) throw new Error(`IPC channel ${channel} already has a handler`)
      registered.add(channel)
      options.ipcMain.handle(channel, (event: IpcSenderInfo, ...args: unknown[]) =>
        dispatch(channel, handler, event, args),
      )
    },

    emit(target, targetSurface, channel, payload) {
      if (!isSurfaceAllowed(eventContract[channel].access, targetSurface)) {
        throw new Error(`${channel} may not be sent to ${describeSurface(targetSurface)}`)
      }
      if (target.isDestroyed()) return
      target.send(channel, payload)
    },

    dispose() {
      for (const channel of registered) options.ipcMain.removeHandler(channel)
      registered.clear()
    },
  }
}
