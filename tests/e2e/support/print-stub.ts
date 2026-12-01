import type { ElectronApplication } from '@playwright/test'

interface PrintStubState {
  /** The URL of each webContents `print()` was called on, in order. */
  calls: string[]
  /** Callbacks of dialogs still "open". */
  pending: ((success: boolean, failureReason: string) => void)[]
}

/**
 * Replaces `WebContents.prototype.print` so tests never open the system print dialog (an
 * app-modal panel on macOS that also keeps the app from quitting). Each call is recorded and
 * its dialog stays "open" until `closePrintDialogs`.
 */
export async function stubPrinting(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ webContents }) => {
    const [any] = webContents.getAllWebContents()
    if (any === undefined) throw new Error('no webContents to find the prototype')
    const proto = Object.getPrototypeOf(any) as {
      print: (options: unknown, callback?: (success: boolean, reason: string) => void) => void
    }
    const state: PrintStubState = { calls: [], pending: [] }
    ;(globalThis as { __print?: PrintStubState }).__print = state
    proto.print = function print(this: Electron.WebContents, _options, callback) {
      state.calls.push(this.getURL())
      if (callback !== undefined) state.pending.push(callback)
    }
  })
}

/** URLs printed so far. */
export function printCalls(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => [
    ...((globalThis as { __print?: PrintStubState }).__print?.calls ?? []),
  ])
}

/** Closes every "open" print dialog (as Cancel would). */
export async function closePrintDialogs(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const state = (globalThis as { __print?: PrintStubState }).__print
    for (const callback of state?.pending.splice(0) ?? []) callback(false, 'cancelled')
  })
}
