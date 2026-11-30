/** Wire format of every invoke response. Thrown errors never cross the IPC boundary raw. */
export type IpcErrorCode = 'forbidden' | 'invalid-request' | 'internal'

export interface IpcFailure {
  readonly code: IpcErrorCode
  readonly message: string
}

export type IpcResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: IpcFailure }
