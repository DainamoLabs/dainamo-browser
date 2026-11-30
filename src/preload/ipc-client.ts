import { ipcRenderer, type IpcRendererEvent } from 'electron'
import type {
  EventChannel,
  EventPayload,
  InvokeChannel,
  InvokeRequest,
  InvokeResponse,
} from '@shared/ipc/contract'
import type { IpcResult } from '@shared/ipc/result'

// Type-only imports: the contract's zod schemas are never bundled into preloads.

type RequestArgs<C extends InvokeChannel> =
  InvokeRequest<C> extends undefined ? [] : [InvokeRequest<C>]

/** Calls an invoke channel and unwraps the main process's `IpcResult` envelope. */
export async function invoke<C extends InvokeChannel>(
  channel: C,
  ...request: RequestArgs<C>
): Promise<InvokeResponse<C>> {
  const result = (await ipcRenderer.invoke(channel, ...request)) as IpcResult<InvokeResponse<C>>
  if (result.ok) return result.value
  throw new Error(`[${result.error.code}] ${result.error.message}`)
}

/**
 * Subscribes to an event channel. The renderer only ever sees the payload, never the
 * Electron event object (which would expose the sender).
 */
export function subscribe<C extends EventChannel>(
  channel: C,
  listener: (payload: EventPayload<C>) => void,
): () => void {
  const wrapped = (_event: IpcRendererEvent, payload: unknown) => {
    listener(payload as EventPayload<C>)
  }
  ipcRenderer.on(channel, wrapped)
  return () => {
    ipcRenderer.removeListener(channel, wrapped)
  }
}
