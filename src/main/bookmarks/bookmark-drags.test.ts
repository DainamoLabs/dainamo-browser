import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BOOKMARK_DRAG_ENDED_GRACE_MS,
  BOOKMARK_DRAG_TTL_MS,
  createBookmarkDragRegistry,
  DragSenderGoneError,
  DragTokenTakenError,
  type BookmarkDragRegistry,
  type SenderEvents,
} from './bookmark-drags'

const T1 = '11111111-1111-4111-8111-111111111111'
const T2 = '22222222-2222-4222-8222-222222222222'
const T3 = '33333333-3333-4333-8333-333333333333'

let clock = 0
let registry: BookmarkDragRegistry
/** Each watched sender's callbacks. */
const watched = new Map<number, SenderEvents>()
const gone = { get: (senderId: number) => watched.get(senderId)?.destroyed }
const stops = new Map<number, ReturnType<typeof vi.fn>>()
/** Senders that are already destroyed. */
const destroyed = new Set<number>()

beforeEach(() => {
  clock = 1_000
  watched.clear()
  stops.clear()
  destroyed.clear()
  registry = createBookmarkDragRegistry({
    now: () => clock,
    watchSender: (senderId, events) => {
      if (destroyed.has(senderId)) return undefined
      watched.set(senderId, events)
      const stop = vi.fn()
      stops.set(senderId, stop)
      return stop
    },
  })
})

describe('bookmark drag registry', () => {
  it('maps a token to its bookmark once', () => {
    registry.start(1, T1, 7)
    expect(registry.take(T1)).toBe(7)
    // Single use: a second drop with the same token moves nothing.
    expect(registry.take(T1)).toBeNull()
    expect(registry.size).toBe(0)
  })

  it('knows nothing of a token it was never given', () => {
    registry.start(1, T1, 7)
    expect(registry.take(T2)).toBeNull()
    expect(registry.take(T1)).toBe(7)
  })

  it('expires a drag that never ends', () => {
    registry.start(1, T1, 7)
    clock += BOOKMARK_DRAG_TTL_MS - 1
    registry.start(2, T2, 8)
    clock += 1
    expect(registry.take(T1)).toBeNull()
    expect(registry.take(T2)).toBe(8)
  })

  it('keeps an ended drag for a short grace only (a drop may still be on its way)', () => {
    registry.start(1, T1, 7)
    registry.start(2, T2, 8)
    registry.end(1, T1, false)
    registry.end(2, T2, false)
    clock += BOOKMARK_DRAG_ENDED_GRACE_MS - 1
    expect(registry.take(T1)).toBe(7)
    clock += 1
    expect(registry.take(T2)).toBeNull()
  })

  it('lets only the sender that started a drag end it', () => {
    registry.start(1, T1, 7)
    registry.end(2, T1, false)
    registry.end(2, T1, true)
    clock += BOOKMARK_DRAG_ENDED_GRACE_MS + 1
    expect(registry.take(T1)).toBe(7)
  })

  it('forgets a settled drag at once (dropped in its own renderer, or cancelled)', () => {
    registry.start(1, T1, 7)
    registry.end(1, T1, true)
    // No grace: a page cannot replay the token after an own-renderer drop.
    expect(registry.take(T1)).toBeNull()
    expect(registry.size).toBe(0)
  })

  it("forgets a sender's drag when it starts loading another document", () => {
    registry.start(1, T1, 7)
    registry.start(2, T2, 8)
    watched.get(1)?.navigated()
    expect(registry.take(T1)).toBeNull()
    expect(registry.take(T2)).toBe(8)
    // Still watched: its next drag works and is forgotten the same way.
    registry.start(1, T3, 9)
    expect(stops.size).toBe(2)
    expect(registry.take(T3)).toBe(9)
  })

  it('keeps one drag per sender: a new drag replaces the previous one', () => {
    registry.start(1, T1, 7)
    registry.start(1, T2, 8)
    expect(registry.take(T1)).toBeNull()
    expect(registry.take(T2)).toBe(8)
    // Other senders' drags are their own.
    registry.start(1, T1, 7)
    registry.start(2, T3, 9)
    expect(registry.size).toBe(2)
    expect(registry.take(T3)).toBe(9)
    expect(registry.take(T1)).toBe(7)
  })

  it('never reassigns a live token, from any sender', () => {
    registry.start(1, T1, 7)
    expect(() => {
      registry.start(2, T1, 8)
    }).toThrow(DragTokenTakenError)
    expect(() => {
      registry.start(1, T1, 8)
    }).toThrow(DragTokenTakenError)
    expect(registry.take(T1)).toBe(7)
    // Once expired, it is no longer in use.
    registry.start(1, T1, 7)
    clock += BOOKMARK_DRAG_TTL_MS
    registry.start(2, T1, 8)
    expect(registry.take(T1)).toBe(8)
  })

  it("forgets a sender's drag when the sender is destroyed, and only that one", () => {
    registry.start(1, T1, 7)
    registry.start(2, T2, 8)
    gone.get(1)?.()
    expect(registry.take(T1)).toBeNull()
    expect(registry.take(T2)).toBe(8)
    // A sender is watched once, however many drags it starts.
    registry.start(2, T3, 9)
    expect(stops.size).toBe(2)
  })

  it('registers nothing for a sender that is already gone', () => {
    destroyed.add(3)
    expect(() => {
      registry.start(3, T1, 7)
    }).toThrow(DragSenderGoneError)
    expect(registry.take(T1)).toBeNull()
  })

  it('stops watching senders and forgets every drag when disposed', () => {
    registry.start(1, T1, 7)
    registry.start(2, T2, 8)
    registry.dispose()
    expect(stops.get(1)).toHaveBeenCalledOnce()
    expect(stops.get(2)).toHaveBeenCalledOnce()
    expect(registry.take(T1)).toBeNull()
    expect(registry.size).toBe(0)
  })
})
