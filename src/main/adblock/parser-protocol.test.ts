import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testLogger } from '../storage/testing'
import { parseInProcess, type ParserProcess } from './parser-protocol'

function fakeProcess() {
  const handlers = new Map<string, (value?: unknown) => void>()
  const child = {
    postMessage: vi.fn(),
    kill: vi.fn(() => true),
    once: (event: string, listener: (value?: unknown) => void) => {
      handlers.set(event, listener)
      return child
    },
    emit: (event: string, value?: unknown) => {
      handlers.get(event)?.(value)
    },
  }
  return child
}

describe('parseInProcess (D-095)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends the lists once spawned and resolves with the engine, ending the process', async () => {
    const child = fakeProcess()
    const parsed = parseInProcess(['a', 'b'], () => child as unknown as ParserProcess, testLogger())
    expect(child.postMessage).not.toHaveBeenCalled()
    child.emit('spawn')
    expect(child.postMessage).toHaveBeenCalledWith({ lists: ['a', 'b'] })
    child.emit('message', { ok: true, engine: new Uint8Array([1, 2]) })
    await expect(parsed).resolves.toEqual(new Uint8Array([1, 2]))
    expect(child.kill).toHaveBeenCalledTimes(1)
    child.emit('exit', 0)
    expect(child.kill).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a failure', { ok: false, message: 'bad' }, 'parsing the filter lists failed: bad'],
    ['nonsense', { ok: true, engine: 'x' }, 'nonsense'],
  ])('rejects %s', async (_, message, error) => {
    const child = fakeProcess()
    const parsed = parseInProcess([], () => child as unknown as ParserProcess, testLogger())
    child.emit('message', message)
    await expect(parsed).rejects.toThrow(error)
    expect(child.kill).toHaveBeenCalled()
  })

  it('ends the process when cancelled, or does not start it when already cancelled', async () => {
    const child = fakeProcess()
    const abort = new AbortController()
    const parsed = parseInProcess(
      ['a'],
      () => child as unknown as ParserProcess,
      testLogger(),
      abort.signal,
    )
    child.emit('spawn')
    abort.abort()
    await expect(parsed).rejects.toThrow('cancelled')
    expect(child.kill).toHaveBeenCalledTimes(1)

    const fork = vi.fn(() => fakeProcess() as unknown as ParserProcess)
    await expect(parseInProcess([], fork, testLogger(), abort.signal)).rejects.toThrow('cancelled')
    expect(fork).not.toHaveBeenCalled()
  })

  it('rejects when the process exits or takes too long', async () => {
    const exits = fakeProcess()
    const exited = parseInProcess([], () => exits as unknown as ParserProcess, testLogger())
    exits.emit('exit', 1)
    await expect(exited).rejects.toThrow('exited (1)')

    const slow = fakeProcess()
    const timedOut = parseInProcess(
      [],
      () => slow as unknown as ParserProcess,
      testLogger(),
      undefined,
      100,
    )
    const settled = expect(timedOut).rejects.toThrow('too long')
    vi.advanceTimersByTime(100)
    await settled
    expect(slow.kill).toHaveBeenCalled()
  })
})
