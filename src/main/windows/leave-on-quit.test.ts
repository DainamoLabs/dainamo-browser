import { describe, expect, it, vi } from 'vitest'
import { testLogger } from '../storage/testing'
import { installLeaveOnQuit, type LeaveConfirmer, type QuittingApp } from './leave-on-quit'

/**
 * An app whose quit() emits `before-quit` synchronously, as Electron's does, and, like
 * Electron, ignores a quit() made while `before-quit` is being dispatched, which includes
 * the microtasks run before the native dispatch returns (modelled as: until the next task).
 */
function fakeApp() {
  const listeners: ((event: Electron.Event) => void)[] = []
  let quits = 0
  let ignored = 0
  let dispatching = false
  const app: QuittingApp = {
    on: (_name, listener) => listeners.push(listener),
    off: (_name, listener) => listeners.splice(listeners.indexOf(listener), 1),
    quit: () => {
      if (dispatching) {
        ignored += 1
        return
      }
      const event = {
        defaultPrevented: false,
        preventDefault() {
          event.defaultPrevented = true
        },
      }
      dispatching = true
      setImmediate(() => {
        dispatching = false
      })
      for (const listener of listeners) listener(event)
      if (!event.defaultPrevented) quits += 1
    },
  }
  return { app, quits: () => quits, ignored: () => ignored, listeners }
}

/** A window whose pages agree (or not); agreeing ends its need to ask, as TabManager's does. */
class FakeWindow implements LeaveConfirmer {
  needsLeaveConfirmation: boolean
  readonly confirmClose = vi.fn(async () => {
    const leave = await this.answer()
    if (leave) this.needsLeaveConfirmation = false
    return leave
  })
  readonly closeCancelled = vi.fn()
  constructor(
    needs: boolean,
    private readonly answer: () => Promise<boolean> = () => Promise.resolve(true),
  ) {
    this.needsLeaveConfirmation = needs
  }
}

/** Lets pending promises and `setImmediate` callbacks run. */
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

const install = (app: QuittingApp, windows: () => Iterable<LeaveConfirmer>) => {
  const saveSession = vi.fn()
  const leave = installLeaveOnQuit({ app, windows, saveSession, log: testLogger() })
  return { leave, saveSession }
}

describe('installLeaveOnQuit', () => {
  it('quits at once when no page needs asking', () => {
    const { app, quits } = fakeApp()
    const windows = [new FakeWindow(false)]
    const { saveSession } = install(app, () => windows)
    app.quit()
    expect(quits()).toBe(1)
    expect(windows[0]?.confirmClose).not.toHaveBeenCalled()
    expect(saveSession).not.toHaveBeenCalled()
  })

  it('holds the quit, saves the session, asks each window in turn, then quits from a later task', async () => {
    const { app, quits, ignored } = fakeApp()
    let answer: (leave: boolean) => void = () => undefined
    const windows = [
      new FakeWindow(
        true,
        () =>
          new Promise((resolve) => {
            answer = resolve
          }),
      ),
      new FakeWindow(false),
      new FakeWindow(true),
    ]
    const { leave, saveSession } = install(app, () => windows)
    app.quit()
    expect(quits()).toBe(0)
    expect(saveSession).toHaveBeenCalledTimes(1)
    await settle()
    // A second Cmd+Q while asking does not ask again.
    app.quit()
    await settle()
    expect(windows[0]?.confirmClose).toHaveBeenCalledTimes(1)
    expect(leave.quitting).toBe(false)
    answer(true)
    await settle()
    // Quit again from a later task: one made in the answer's continuation would be ignored.
    expect(quits()).toBe(1)
    expect(ignored()).toBe(0)
    expect(leave.quitting).toBe(true)
    expect(windows.map((w) => w.confirmClose.mock.calls.length)).toEqual([1, 0, 1])
  })

  it('quits even when every page agreed within the quit dispatch itself', async () => {
    const { app, quits, ignored } = fakeApp()
    install(app, () => [new FakeWindow(true)])
    app.quit()
    await settle()
    expect(ignored()).toBe(0)
    expect(quits()).toBe(1)
  })

  it('also asks a window the user acted on while another was asking', async () => {
    const { app, quits } = fakeApp()
    const later = new FakeWindow(false)
    let answer: (leave: boolean) => void = () => undefined
    const first = new FakeWindow(
      true,
      () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    )
    install(app, () => [first, later])
    app.quit()
    await settle()
    later.needsLeaveConfirmation = true
    answer(true)
    await settle()
    expect(later.confirmClose).toHaveBeenCalledTimes(1)
    expect(quits()).toBe(1)
  })

  it('cancels the quit on Stay; windows already asked get their tabs back', async () => {
    const { app, quits } = fakeApp()
    const windows = [
      new FakeWindow(true),
      new FakeWindow(true, () => Promise.resolve(false)),
      new FakeWindow(true),
    ]
    const { leave } = install(app, () => windows)
    app.quit()
    await settle()
    expect(quits()).toBe(0)
    expect(leave.quitting).toBe(false)
    expect(windows[0]?.closeCancelled).toHaveBeenCalledTimes(1)
    expect(windows[2]?.confirmClose).not.toHaveBeenCalled()
    // The next quit asks again.
    windows[1] = new FakeWindow(true)
    app.quit()
    await settle()
    expect(quits()).toBe(1)
  })

  it('quits without asking when the system ends the session, after saving', async () => {
    const { app, quits } = fakeApp()
    const windows = [new FakeWindow(true)]
    const { leave, saveSession } = install(app, () => windows)
    leave.systemEnding()
    expect(saveSession).toHaveBeenCalledTimes(1)
    expect(leave.quitting).toBe(true)
    await settle()
    expect(quits()).toBe(1)
    expect(windows[0]?.confirmClose).not.toHaveBeenCalled()
  })

  it('stops asking when the system ends the session meanwhile', async () => {
    const { app, quits } = fakeApp()
    let answer: (leave: boolean) => void = () => undefined
    const asked = new FakeWindow(
      true,
      () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    )
    const { leave } = install(app, () => [asked])
    app.quit()
    await settle()
    leave.systemEnding()
    await settle()
    expect(quits()).toBe(1)
    // A late Stay changes nothing.
    answer(false)
    await settle()
    expect(asked.closeCancelled).not.toHaveBeenCalled()
  })

  it('quits anyway when asking fails, and can be removed', async () => {
    const { app, quits, listeners } = fakeApp()
    const failing = new FakeWindow(true, () => Promise.reject(new Error('gone')))
    const { leave } = install(app, () => [failing])
    app.quit()
    await settle()
    expect(quits()).toBe(1)
    leave.dispose()
    expect(listeners).toHaveLength(0)
  })
})
