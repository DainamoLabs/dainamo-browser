import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testLogger } from '../storage/testing'
import {
  attemptDiscard,
  availableMemory,
  createTabDiscarder,
  DEFAULT_DISCARD_POLICY,
  isDiscardable,
  isHeld,
  isMemoryLow,
  pickTabsToDiscard,
  type DiscardTarget,
  type InputCheck,
  type UnloadResult,
} from './tab-discarder'
import type { DiscardCandidate, DiscardHold } from './tab-manager'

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
  unloading: false,
  hold: null,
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
    ['being unloaded already', { unloading: true }],
    ['holding unsaved form input', { hold: { reason: 'unsaved', at: LATER } }],
    ['refusing to unload (beforeunload)', { hold: { reason: 'beforeunload', at: 0 } }],
    ['not answering, until it is asked again', { hold: { reason: 'unanswered', at: LATER } }],
  ] as const)('never discards a tab that is %s', (_name, changes) => {
    const policy = DEFAULT_DISCARD_POLICY
    expect(isDiscardable(candidate(1), LATER, policy)).toBe(true)
    expect(isDiscardable(candidate(1, changes), LATER, policy)).toBe(false)
    expect(
      pickTabsToDiscard([candidate(1, changes)], LATER, { ...policy, maxPerCheck: 5 }),
    ).toEqual([])
  })

  it('asks a page that did not answer again after a while; other holds stay', () => {
    const policy = DEFAULT_DISCARD_POLICY
    expect(policy.retryUnansweredMs).toBe(10 * MINUTE)
    const unanswered: DiscardHold = { reason: 'unanswered', at: LATER }
    expect(isHeld(unanswered, LATER + 9 * MINUTE, policy)).toBe(true)
    expect(isHeld(unanswered, LATER + 10 * MINUTE, policy)).toBe(false)
    expect(isDiscardable(candidate(1, { hold: unanswered }), LATER + 10 * MINUTE, policy)).toBe(
      true,
    )
    for (const reason of ['unsaved', 'beforeunload'] as const) {
      expect(isHeld({ reason, at: LATER }, LATER + 1000 * MINUTE, policy)).toBe(true)
    }
    expect(isHeld(null, LATER, policy)).toBe(false)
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

/** A page as the fake target answers for it. */
interface FakePage {
  readonly input?: InputCheck | Promise<InputCheck>
  readonly unload?: UnloadResult | Promise<UnloadResult>
  /** Runs while the page is asked (e.g. the user activates the tab meanwhile). */
  readonly whileAsked?: () => void
}

type FakeTarget = DiscardTarget & {
  readonly discarded: number[]
  readonly asked: number[]
  readonly unloads: number[]
  readonly holds: Map<number, DiscardHold>
}

/** A window's tabs whose pages answer as `pages` says (clean and willing by default). */
const target = (
  tabs: DiscardCandidate[],
  pages: Readonly<Record<number, FakePage>> = {},
): FakeTarget => {
  const discarded: number[] = []
  const asked: number[] = []
  const unloads: number[] = []
  const holds = new Map<number, DiscardHold>()
  return {
    discarded,
    asked,
    unloads,
    holds,
    discardCandidates: () =>
      tabs
        .filter((tab) => !discarded.includes(tab.id))
        .map((tab) => ({ ...tab, hold: holds.get(tab.id) ?? tab.hold })),
    checkUnsavedInput: async (id) => {
      asked.push(id)
      pages[id]?.whileAsked?.()
      return pages[id]?.input ?? 'clean'
    },
    unload: async (id) => {
      unloads.push(id)
      const result = await (pages[id]?.unload ?? 'unloaded')
      if (result === 'unloaded') discarded.push(id)
      return result
    },
    hold: (id, reason, at) => {
      holds.set(id, { reason, at })
    },
  }
}

describe('attemptDiscard', () => {
  const policy = DEFAULT_DISCARD_POLICY

  it('unloads a clean page that lets it go', async () => {
    const a = target([candidate(1)])
    expect(await attemptDiscard(a, 1, LATER, policy)).toBe('discarded')
    expect(a.asked).toEqual([1])
    expect(a.unloads).toEqual([1])
    expect(a.holds.size).toBe(0)
  })

  it('never unloads a page with unsaved form input, and holds it', async () => {
    const a = target([candidate(1)], { 1: { input: 'unsaved' } })
    expect(await attemptDiscard(a, 1, LATER, policy)).toBe('kept: unsaved input')
    expect(a.unloads).toEqual([])
    expect(a.holds.get(1)).toEqual({ reason: 'unsaved', at: LATER })
  })

  it('never unloads a page that does not answer, and holds it for a retry', async () => {
    const a = target([candidate(1)], { 1: { input: 'unanswered' } })
    expect(await attemptDiscard(a, 1, LATER, policy)).toBe('kept: unanswered')
    expect(a.unloads).toEqual([])
    expect(a.holds.get(1)).toEqual({ reason: 'unanswered', at: LATER })
  })

  it('holds a page whose beforeunload refuses', async () => {
    const a = target([candidate(1)], { 1: { unload: 'refused' } })
    expect(await attemptDiscard(a, 1, LATER, policy)).toBe('kept: beforeunload')
    expect(a.discarded).toEqual([])
    expect(a.holds.get(1)).toEqual({ reason: 'beforeunload', at: LATER })
  })

  it('reports an unload the page has not answered yet as pending', async () => {
    const a = target([candidate(1)], { 1: { unload: 'timeout' } })
    expect(await attemptDiscard(a, 1, LATER, policy)).toBe('pending')
    expect(a.holds.size).toBe(0)
  })

  it('skips a tab that is gone or no longer qualifies once its page answered', async () => {
    const tabs = [candidate(1), candidate(2)]
    const a = target(tabs, {
      1: { input: 'gone' },
      // The user activates the tab while its page is asked.
      2: {
        whileAsked: () => {
          tabs[1] = candidate(2, { active: true })
        },
      },
    })
    expect(await attemptDiscard(a, 1, LATER, policy)).toBe('skipped')
    expect(await attemptDiscard(a, 2, LATER, policy)).toBe('skipped')
    expect(a.unloads).toEqual([])
    expect(a.holds.size).toBe(0)
  })
})

describe('the tab discarder', () => {
  let memory = { total: 16 * GB, free: 8 * GB }
  let enabled = true
  let clock = 0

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

  it('discards one tab per check across windows while memory is low', async () => {
    const a = target([candidate(1, { lastActive: 50 }), candidate(2, { active: true })])
    const b = target([candidate(3, { lastActive: 20 }), candidate(4, { lastActive: 90 })])
    const discarder = make([a, b])
    expect(await discarder.check()).toBe(0)
    expect(a.asked).toEqual([])
    memory = { total: 16 * GB, free: 100 * 1024 }
    expect(await discarder.check()).toBe(1)
    expect(b.discarded).toEqual([3])
    // The timer checks again.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(a.discarded).toEqual([1])
    await vi.advanceTimersByTimeAsync(30_000)
    expect(b.discarded).toEqual([3, 4])
    // Only the active tab is left.
    expect(await discarder.check()).toBe(0)
    discarder.dispose()
  })

  it('moves on to the next tab when pages keep theirs, a few tabs per check', async () => {
    const a = target(
      [1, 2, 3, 4, 5].map((id) => candidate(id)),
      {
        1: { input: 'unsaved' },
        2: { unload: 'refused' },
        3: { input: 'unanswered' },
      },
    )
    const discarder = make([a])
    memory = { total: 16 * GB, free: 1024 }
    // Three tries: none of them could go.
    expect(await discarder.check()).toBe(0)
    expect(a.asked).toEqual([1, 2, 3])
    expect(a.unloads).toEqual([2])
    expect([...a.holds.keys()]).toEqual([1, 2, 3])
    // Held tabs are not asked again.
    expect(await discarder.check()).toBe(1)
    expect(await discarder.check()).toBe(1)
    expect(a.discarded).toEqual([4, 5])
    expect(await discarder.check()).toBe(0)
    expect(a.asked).toEqual([1, 2, 3, 4, 5])
    // The page that did not answer is asked again later.
    expect(await discarder.check(LATER + 10 * MINUTE)).toBe(0)
    expect(a.asked).toEqual([1, 2, 3, 4, 5, 3])
    discarder.dispose()
  })

  it('runs one check at a time; activity does not start another meanwhile', async () => {
    let answer: (result: UnloadResult) => void = () => undefined
    const slow = new Promise<UnloadResult>((resolve) => {
      answer = resolve
    })
    const a = target([candidate(1), candidate(2)], { 1: { unload: slow } })
    const discarder = make([a])
    memory = { total: 16 * GB, free: 1024 }
    const first = discarder.check()
    await vi.advanceTimersByTimeAsync(0)
    expect(a.unloads).toEqual([1])
    clock = LATER + 10_000
    discarder.nudge()
    await vi.advanceTimersByTimeAsync(30_000)
    // Neither the nudge nor the timer started a check while the first waits.
    expect(a.asked).toEqual([1])
    const second = discarder.check()
    answer('unloaded')
    expect(await first).toBe(1)
    expect(await second).toBe(1)
    expect(a.discarded).toEqual([1, 2])
    discarder.dispose()
  })

  it('waits until tabs have been in the background long enough, or checks at a given time', async () => {
    const a = target([candidate(1, { lastActive: LATER - MINUTE })])
    const discarder = make([a])
    memory = { total: 16 * GB, free: 1024 }
    expect(await discarder.check()).toBe(0)
    expect(await discarder.check(LATER + 9 * MINUTE)).toBe(1)
    discarder.dispose()
  })

  it('does nothing when turned off in Settings', async () => {
    const a = target([candidate(1)])
    const discarder = make([a])
    memory = { total: 16 * GB, free: 1024 }
    enabled = false
    expect(await discarder.check()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(a.discarded).toEqual([])
    expect(a.asked).toEqual([])
    discarder.dispose()
  })

  it('checks on activity, at most once per gap', async () => {
    const a = target([candidate(1), candidate(2), candidate(3)])
    const discarder = make([a])
    memory = { total: 16 * GB, free: 1024 }
    clock = LATER + 10_000
    discarder.nudge()
    clock = LATER + 11_000
    discarder.nudge()
    await vi.advanceTimersByTimeAsync(0)
    expect(a.discarded).toEqual([1])
    clock = LATER + 12_500
    discarder.nudge()
    await vi.advanceTimersByTimeAsync(0)
    expect(a.discarded).toEqual([1, 2])
    discarder.dispose()
    clock = LATER + 20_000
    discarder.nudge()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(a.discarded).toEqual([1, 2])
  })

  it('logs a memory read that fails and discards nothing', async () => {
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
    expect(await discarder.check()).toBe(0)
    expect(log.warn).toHaveBeenCalledTimes(1)
    discarder.dispose()
  })
})
