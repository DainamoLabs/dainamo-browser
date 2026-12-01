import type { Logger } from '../logging'
import type { DiscardCandidate } from './tab-manager'

/**
 * Tab discarding under memory pressure (docs/architecture.md, "Tab discarding"; D-066).
 * The policy is pure; the discarder polls the system's memory cheaply and asks the windows'
 * tab managers to discard.
 */

/** `process.getSystemMemoryInfo()`'s fields this uses, in KB (some per platform). */
export interface SystemMemory {
  readonly total: number
  readonly free: number
  /** Linux: MemAvailable (free plus reclaimable page cache). */
  readonly available?: number
  /** macOS: file-backed (cache) pages, which the system can reclaim. */
  readonly fileBacked?: number
  /** macOS: purgeable memory, which the system can reclaim. */
  readonly purgeable?: number
}

/**
 * The memory the system can still hand out without swapping, in KB. `free` alone is
 * misleading on macOS and Linux, which keep "free" memory as file cache: macOS adds its
 * file-backed and purgeable pages, Linux reports MemAvailable; on Windows `free` is already
 * the available physical memory.
 */
export function availableMemory(memory: SystemMemory, platform: NodeJS.Platform): number {
  const known = (value: number | undefined) =>
    value !== undefined && Number.isFinite(value) && value > 0 ? value : 0
  if (platform === 'linux' && known(memory.available) > 0) return known(memory.available)
  if (platform === 'darwin') {
    return memory.free + known(memory.fileBacked) + known(memory.purgeable)
  }
  return memory.free
}

export interface DiscardPolicy {
  /** Memory is low below this share of the total… */
  readonly lowFreeShare: number
  /** …or below this many KB, whichever is smaller (big machines keep less in reserve). */
  readonly lowFreeKb: number
  /** Tabs discarded per check at most: one at a time, then look again. */
  readonly maxPerCheck: number
  /** A tab must have been in the background this long (ms), as in Chrome. */
  readonly minBackgroundMs: number
}

export const DEFAULT_DISCARD_POLICY: DiscardPolicy = {
  lowFreeShare: 0.03,
  lowFreeKb: 512 * 1024,
  maxPerCheck: 1,
  minBackgroundMs: 10 * 60_000,
}

/**
 * Whether the system is short of memory: less than `lowFreeShare` of it, or `lowFreeKb`,
 * is available (whichever is smaller). Unknown (zero) totals are not.
 */
export function isMemoryLow(
  memory: SystemMemory,
  policy: DiscardPolicy,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!(memory.total > 0) || !(memory.free >= 0)) return false
  const threshold = Math.min(memory.total * policy.lowFreeShare, policy.lowFreeKb)
  return availableMemory(memory, platform) < threshold
}

/**
 * Whether a tab may be discarded at `now`: a background tab with a page that has been in
 * the background for `minBackgroundMs`, is not the tab the user just left, and is not
 * pinned, playing sound, loading, crashed, waiting on a prompt (permission, sign-in,
 * external app), granted the camera, microphone or screen capture (it may be in a call), or
 * typed into (its form input would be lost). Electron cannot tell whether a page has a
 * `beforeunload` handler, so typing and the minimum background time stand in for it.
 */
export function isDiscardable(
  tab: DiscardCandidate,
  now: number,
  policy: Pick<DiscardPolicy, 'minBackgroundMs'>,
): boolean {
  return (
    tab.loaded &&
    !tab.active &&
    !tab.justLeft &&
    !tab.pinned &&
    !tab.audible &&
    !tab.loading &&
    !tab.hasPrompt &&
    !tab.crashed &&
    !tab.capturing &&
    !tab.typed &&
    now - tab.lastActive >= policy.minBackgroundMs
  )
}

/** The tabs to discard now: the least recently used discardable ones, at most `max`. */
export function pickTabsToDiscard<T extends DiscardCandidate>(
  tabs: readonly T[],
  now: number,
  policy: Pick<DiscardPolicy, 'maxPerCheck' | 'minBackgroundMs'>,
): T[] {
  return tabs
    .filter((tab) => isDiscardable(tab, now, policy))
    .sort((a, b) => a.lastActive - b.lastActive)
    .slice(0, Math.max(0, policy.maxPerCheck))
}

/** A window's tabs as the discarder sees them. */
export interface DiscardTarget {
  discardCandidates(): DiscardCandidate[]
  discard(id: number): boolean
}

export interface TabDiscarderOptions {
  /** Every open window's tab manager. */
  readonly targets: () => Iterable<DiscardTarget>
  /** The system's memory (`process.getSystemMemoryInfo`). */
  readonly memory: () => SystemMemory
  /** Settings → Performance: "Free memory from inactive tabs". */
  readonly enabled: () => boolean
  readonly log: Logger
  readonly policy?: DiscardPolicy
  /** Which platform's memory fields to read (tests). */
  readonly platform?: NodeJS.Platform
  /** How often memory is checked. */
  readonly intervalMs?: number
  /** Activity (tabs opened or switched) checks sooner, but not more often than this. */
  readonly minGapMs?: number
  readonly now?: () => number
}

export interface TabDiscarder {
  /** Tabs were opened, switched or closed: memory is checked if it was not just checked. */
  nudge(): void
  /**
   * Checks now; returns the number of tabs discarded. `at` overrides the clock (tests: a
   * tab's background time).
   */
  check(at?: number): number
  dispose(): void
}

export function createTabDiscarder(options: TabDiscarderOptions): TabDiscarder {
  const policy = options.policy ?? DEFAULT_DISCARD_POLICY
  const now = options.now ?? Date.now
  const minGapMs = options.minGapMs ?? 2_000
  let lastCheck = Number.NEGATIVE_INFINITY
  let disposed = false

  const check = (at?: number): number => {
    if (disposed) return 0
    lastCheck = now()
    if (!options.enabled()) return 0
    let memory: SystemMemory
    try {
      memory = options.memory()
    } catch (error) {
      options.log.warn('could not read the system memory', { error })
      return 0
    }
    if (!isMemoryLow(memory, policy, options.platform ?? process.platform)) return 0
    const tabs = [...options.targets()].flatMap((target) =>
      target.discardCandidates().map((tab) => ({ ...tab, target })),
    )
    let discarded = 0
    for (const tab of pickTabsToDiscard(tabs, at ?? lastCheck, policy)) {
      if (tab.target.discard(tab.id)) discarded += 1
    }
    if (discarded > 0) {
      options.log.info('discarded background tabs: memory is low', {
        discarded,
        availableMb: Math.round(
          availableMemory(memory, options.platform ?? process.platform) / 1024,
        ),
        totalMb: Math.round(memory.total / 1024),
      })
    }
    return discarded
  }

  const timer = setInterval(() => check(), options.intervalMs ?? 30_000)
  // The timer alone never keeps the app running.
  timer.unref()

  return {
    nudge() {
      if (now() - lastCheck < minGapMs) return
      check()
    },
    check: (at) => check(at),
    dispose() {
      disposed = true
      clearInterval(timer)
    },
  }
}
