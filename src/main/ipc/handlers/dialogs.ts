import { DialogAlreadyOpenError } from '../../windows/dialog-guard'
import { IpcRejection } from '../router'

/**
 * Runs a native-dialog dependency, turning "this window already shows a dialog" (one per
 * window, see windows/dialog-guard.ts) into a user-safe rejection.
 */
export async function withDialog<T>(show: () => Promise<T>): Promise<T> {
  try {
    return await show()
  } catch (error) {
    if (error instanceof DialogAlreadyOpenError) {
      throw new IpcRejection('invalid-request', 'a file dialog is already open')
    }
    throw error
  }
}
