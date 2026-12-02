import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatDelta } from '@shared/ipc/contract'
import { createDeltaCoalescer } from './delta-coalescer'

const CONVERSATION = '00000000-0000-4000-8000-000000000001'
const delta = (offset: number, text: string, messageId = 2): ChatDelta => ({
  conversationId: CONVERSATION,
  messageId,
  offset,
  text,
})

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('delta coalescer', () => {
  it('sends the first delta at once, then at most one event per interval', () => {
    const emit = vi.fn<(value: ChatDelta) => void>()
    const coalescer = createDeltaCoalescer(emit, 50)
    coalescer.push(delta(0, 'a'))
    expect(emit).toHaveBeenCalledTimes(1)
    // A burst of 1000 tiny deltas within one interval becomes one event.
    for (let index = 1; index <= 1000; index += 1) coalescer.push(delta(index, 'x'))
    expect(emit).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(50)
    expect(emit).toHaveBeenCalledTimes(2)
    expect(emit).toHaveBeenLastCalledWith(delta(1, 'x'.repeat(1000)))
    // Nothing pending: the timer stops, and the next delta goes out at once.
    vi.advanceTimersByTime(200)
    expect(emit).toHaveBeenCalledTimes(2)
    coalescer.push(delta(1001, 'z'))
    expect(emit).toHaveBeenCalledTimes(3)
  })

  it('keeps deltas of different messages or with gaps apart', () => {
    const emit = vi.fn<(value: ChatDelta) => void>()
    const coalescer = createDeltaCoalescer(emit, 50)
    coalescer.push(delta(0, 'a'))
    coalescer.push(delta(1, 'b'))
    coalescer.push(delta(5, 'c'))
    coalescer.push(delta(0, 'd', 4))
    vi.advanceTimersByTime(50)
    expect(emit.mock.calls.map(([value]) => value)).toEqual([
      delta(0, 'a'),
      delta(1, 'b'),
      delta(5, 'c'),
      delta(0, 'd', 4),
    ])
  })

  it('drops pending text when a snapshot supersedes it, and stops on dispose', () => {
    const emit = vi.fn<(value: ChatDelta) => void>()
    const coalescer = createDeltaCoalescer(emit, 50)
    coalescer.push(delta(0, 'a'))
    coalescer.push(delta(1, 'b'))
    coalescer.discard()
    vi.advanceTimersByTime(100)
    expect(emit).toHaveBeenCalledTimes(1)
    coalescer.push(delta(2, 'c'))
    coalescer.flush()
    expect(emit).toHaveBeenCalledTimes(2)
    coalescer.push(delta(3, 'd'))
    coalescer.dispose()
    vi.advanceTimersByTime(100)
    expect(emit).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })
})
