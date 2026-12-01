import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testLogger } from '../storage/testing'
import {
  availableMemory,
  createTabDiscarder,
  DEFAULT_DISCARD_POLICY,
  isDiscardable,
  isMemoryLow,
  pickTabsToDiscard,
  type DiscardTarget,
} from './tab-discarder'
import type { DiscardCandidate } from './tab-manager'

const GB = 1024 * 1024
const MINUTE = 60_000
/** Long after every candidate's last activity (their default `lastActive` is tiny). */
const LATER = 60 * MINUTE

const candidate = (id: number, changes: Partial<DiscardCandidate> = {}): DiscardCandidate => ({
  id,
  loaded: true,
  active: false,
  pinned: false,
  audible: false,
  loading: false,
  hasPrompt: false,
  crashed: false,
  capturing: false,
  typed: false,
  justLeft: false,
  lastActive: id * 10,
  ...changes,
})

describe('availableMemory', () => {
  const info = { total: 16 * GB, free: 100, available: 5000, fileBacked: 300, purgeable: 20 }

  it('counts reclaimable cache on macOS and MemAvailable on Linux', () => {
    expect(availableMemory(info, 'darwin')).toBe(420)
    expect(availableMemory(info, 'linux')).toBe(5000)
    expect(availableMemory(info, 'win32')).toBe(100)
    // Missing or nonsense platform fields count as nothing.
    expect(availableMemory({ total: 1, free: 7 }, 'linux')).toBe(7)
    expect(availableMemory({ total: 1, free: 7, fileBacked: Number.NaN }, 'darwin')).toBe(7)
  })
})

describe('isMemoryLow', () => {
  it('reads the platform signal', () => {
    const memory = { total: 16 * GB, free: 1024, fileBacked: 4 * GB, available: 1024 }
    expect(isMemoryLow(memory, DEFAULT_DISCARD_POLICY, 'darwin')).toBe(false)
    expect(isMemoryLow(memory, DEFAULT_DISCARD_POLICY, 'linux')).toBe(true)
  })

  it('is low below 3% of the total or 512 MB, whichever is smaller', () => {
    const policy = DEFAULT_DISCARD_POLICY
    // 16 GB: 3% is ~490 MB, below 512 MB.
    expect(isMemoryLow({ total: 16 * GB, free: 400 * 1024 }, policy)).toBe(true)
    expect(isMemoryLow({ total: 16 * GB, free: 500 * 1024 }, policy)).toBe(false)
    // 64 GB: 512 MB is the bound.
    expect(isMemoryLow({ total: 64 * GB, free: 600 * 1024 }, policy)).toBe(false)
    expect(isMemoryLow({ total: 64 * GB, free: 500 * 1024 }, policy)).toBe(true)
    // 4 GB: 3% is ~123 MB.
    expect(isMemoryLow({ total: 4 * GB, free: 200 * 1024 }, policy)).toBe(false)
    expect(isMemoryLow({ total: 4 * GB, free: 100 * 1024 }, policy)).toBe(true)
  })

  it('is never low for unknown or nonsense values', () => {
    expect(isMemoryLow({ total: 0, free: 0 }, DEFAULT_DISCARD_POLICY)).toBe(false)
    expect(isMemoryLow({ total: Number.NaN, free: 1 }, DEFAULT_DISCARD_POLICY)).toBe(false)
    expect(isMemoryLow({ total: 4 * GB, free: -1 }, DEFAULT_DISCARD_POLICY)).toBe(false)
  })
})

describe('the discard policy', () => {
  it.each([
    ['active', { active: true }],
    ['pinned', { pinned: true }],
    ['audible', { audible: true }],
    ['loading', { loading: true }],
    ['waiting on a prompt', { hasPrompt: true }],
    ['crashed', { crashed: true }],
    ['without a page', { loaded: false }],
    ['granted the camera or microphone (maybe in a call)', { capturing: true }],
    ['typed into (form input)', { typed: true }],
    ['the tab the user just left', { justLeft: true }],
  ] as const)('never discards a tab that is %s', (_name, changes) => {
    const policy = DEFAULT_DISCARD_POLICY
    expect(isDiscardable(candidate(1), LATER, policy)).toBe(true)
    expect(isDiscardable(candidate(1, changes), LATER, policy)).toBe(false)
    expect(
      pickTabsToDiscard([candidate(1, changes)], LATER, { ...policy, maxPerCheck: 5 }),
    ).toEqual([])
  })

  it('discards only tabs in the background for at least ten minutes', () => {
    const policy = DEFAULT_DISCARD_POLICY
    expect(policy.minBackgroundMs).toBe(10 * MINUTE)
    const tab = candidate(1, { lastActive: 5 * MINUTE })
    expect(isDiscardable(tab, 14 * MINUTE, policy)).toBe(false)
    expect(isDiscardable(tab, 15 * MINUTE, policy)).toBe(true)
  })

  it('discards the least recently used background tabs first, up to the limit', () => {
    const tabs = [
      candidate(1, { lastActive: 300 }),
      candidate(2, { lastActive: 100, pinned: true }),
      candidate(3, { lastActive: 200 }),
      candidate(4, { lastActive: 50, active: true }),
      candidate(5, { lastActive: 250 }),
    ]
    const policy = { ...DEFAULT_DISCARD_POLICY, maxPerCheck: 2 }
    expect(pickTabsToDiscard(tabs, LATER, policy).map((tab) => tab.id)).toEqual([3, 5])
    expect(pickTabsToDiscard(tabs, LATER, { ...policy, maxPerCheck: 0 })).toEqual([])
  })
})

describe('the tab discarder', () => {
  let memory = { total: 16 * GB, free: 8 * GB }
  let enabled = true
  let clock = 0
  const target = (tabs: DiscardCandidate[]): DiscardTarget & { discarded: number[] } => {
    const discarded: number[] = []
    return {
      discarded,
      discardCandidates: () => tabs.filter((tab) => !discarded.includes(tab.id)),
      discard: (id) => {
        discarded.push(id)
        return true
      },
    }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    memory = { total: 16 * GB, free: 8 * GB }
    enabled = true
    clock = LATER
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const make = (targets: DiscardTarget[]) =>
    createTabDiscarder({
      targets: () => targets,
      memory: () => memory,
      enabled: () => enabled,
      log: testLogger(),
      intervalMs: 30_000,
      minGapMs: 2_000,
      now: () => clock,
      platform: 'win32',
    })

  it('discards one tab per check across windows while memory is low', () => {
    const a = target([candidate(1, { lastActive: 50 }), candidate(2, { active: true })])
    const b = target([candidate(3, { lastActive: 20 }), candidate(4, { lastActive: 90 })])
    const discarder = make([a, b])
    expect(discarder.check()).toBe(0)
    memory = { total: 16 * GB, free: 100 * 1024 }
    expect(discarder.check()).toBe(1)
    expect(b.discarded).toEqual([3])
    // The timer checks again.
    vi.advanceTimersByTime(30_000)
    expect(a.discarded).toEqual([1])
    vi.advanceTimersByTime(30_000)
    expect(b.discarded).toEqual([3, 4])
    // Only the active tab is left.
    expect(discarder.check()).toBe(0)
    discarder.dispose()
  })

  it('waits until tabs have been in the background long enough, or checks at a given time', () => {
    const a = target([candidate(1, { lastActive: LATER - MINUTE })])
    const discarder = make([a])
    memory = { total: 16 * GB, free: 1024 }
    expect(discarder.check()).toBe(0)
    expect(discarder.check(LATER + 9 * MINUTE)).toBe(1)
    discarder.dispose()
  })

  it('does nothing when turned off in Settings', () => {
    const a = target([candidate(1)])
    const discarder = make([a])
    memory = { total: 16 * GB, free: 1024 }
    enabled = false
    expect(discarder.check()).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(a.discarded).toEqual([])
    discarder.dispose()
  })

  it('checks on activity, at most once per gap', () => {
    const a = target([candidate(1), candidate(2), candidate(3)])
    const discarder = make([a])
    memory = { total: 16 * GB, free: 1024 }
    clock = LATER + 10_000
    discarder.nudge()
    clock = LATER + 11_000
    discarder.nudge()
    expect(a.discarded).toEqual([1])
    clock = LATER + 12_500
    discarder.nudge()
    expect(a.discarded).toEqual([1, 2])
    discarder.dispose()
    clock = LATER + 20_000
    discarder.nudge()
    vi.advanceTimersByTime(60_000)
    expect(a.discarded).toEqual([1, 2])
  })

  it('logs a memory read that fails and discards nothing', () => {
    const log = testLogger()
    const a = target([candidate(1)])
    const discarder = createTabDiscarder({
      targets: () => [a],
      memory: () => {
        throw new Error('unavailable')
      },
      enabled: () => true,
      log,
    })
    expect(discarder.check()).toBe(0)
    expect(log.warn).toHaveBeenCalledTimes(1)
    discarder.dispose()
  })
})
