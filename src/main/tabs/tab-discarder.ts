import type { Logger } from '../logging'
import type { DiscardCandidate, DiscardHold } from './tab-manager'

/**
 * Tab discarding under memory pressure (docs/architecture.md, "Tab discarding"; D-066,
 * D-081, D-082). The policy is pure; the discarder polls the system's memory cheaply, picks
 * a tab, asks its page whether it holds unsaved form input (D-082) and then unloads it only
 * if the page's `beforeunload` handlers let it (D-081).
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
  /**
   * Tabs tried per check at most, counting those whose pages keep them: a few pages with
   * unsaved input never stall the discarder, and one check never waits on many pages.
   */
  readonly maxAttemptsPerCheck: number
  /** How long the unsaved-input check may take before the page counts as not answering. */
  readonly inputCheckTimeoutMs: number
  /**
   * How long one check waits for the page's `beforeunload` answer. Chromium itself lets a
   * hung handler run for about 1 s, then unloads the page (D-081).
   */
  readonly unloadTimeoutMs: number
  /** A page that did not answer the input check is asked again after this long. */
  readonly retryUnansweredMs: number
}

export const DEFAULT_DISCARD_POLICY: DiscardPolicy = {
  lowFreeShare: 0.03,
  lowFreeKb: 512 * 1024,
  maxPerCheck: 1,
  minBackgroundMs: 10 * 60_000,
  maxAttemptsPerCheck: 3,
  inputCheckTimeoutMs: 2_000,
  unloadTimeoutMs: 5_000,
  retryUnansweredMs: 10 * 60_000,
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
 * Whether a hold keeps a tab at `now` (D-081, D-082): unsaved input and a `beforeunload`
 * refusal keep it until its page navigates or the user comes back to the tab; a page that
 * did not answer the input check is asked again after `retryUnansweredMs`.
 */
export function isHeld(
  hold: DiscardHold | null,
  now: number,
  policy: Pick<DiscardPolicy, 'retryUnansweredMs'>,
): boolean {
  if (hold === null) return false
  return hold.reason !== 'unanswered' || now - hold.at < policy.retryUnansweredMs
}

/**
 * Whether a tab may be discarded at `now`: a background tab with a page that has been in
 * the background for `minBackgroundMs`, is not the tab the user just left, and is not
 * pinned, playing sound, loading, crashed, waiting on a prompt (permission, sign-in,
 * external app), granted the camera, microphone or screen capture (it may be in a call;
 * Electron has no "capturing now" signal, D-083), typed into (typing also reaches what no
 * form check sees: rich-text and canvas editors), already being unloaded, or held (its page
 * has unsaved form input, refused to unload or did not answer, D-081, D-082). Whether a
 * page holds unsaved input or objects to unloading is only known by asking it, which
 * `attemptDiscard` does.
 */
export function isDiscardable(
  tab: DiscardCandidate,
  now: number,
  policy: Pick<DiscardPolicy, 'minBackgroundMs' | 'retryUnansweredMs'>,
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
    !tab.unloading &&
    !isHeld(tab.hold, now, policy) &&
    now - tab.lastActive >= policy.minBackgroundMs
  )
}

/** The discardable tabs, least recently used first, at most `maxPerCheck`. */
export function pickTabsToDiscard<T extends DiscardCandidate>(
  tabs: readonly T[],
  now: number,
  policy: Pick<DiscardPolicy, 'maxPerCheck' | 'minBackgroundMs' | 'retryUnansweredMs'>,
): T[] {
  return tabs
    .filter((tab) => isDiscardable(tab, now, policy))
    .sort((a, b) => a.lastActive - b.lastActive)
    .slice(0, Math.max(0, policy.maxPerCheck))
}

/**
 * What a page said when asked for unsaved form input (D-082): `gone` if the tab no longer
 * has a page, `unanswered` if the check failed or timed out (a busy or hung page).
 */
export type InputCheck = 'clean' | 'unsaved' | 'unanswered' | 'gone'

/**
 * How an unload ended (D-081): the page let it and the tab was discarded; its
 * `beforeunload` refused (the page stays as it was); no answer within the timeout
 * (Chromium may still finish it, and the tab is then discarded); or it was not started
 * (no page, the active tab, nothing to restore).
 */
export type UnloadResult = 'unloaded' | 'refused' | 'timeout' | 'skipped'

/** A window's tabs as the discarder sees them. */
export interface DiscardTarget {
  discardCandidates(): DiscardCandidate[]
  /** Asks tab `id`'s page whether it has unsaved form input (D-082). */
  checkUnsavedInput(id: number, timeoutMs: number): Promise<InputCheck>
  /** Unloads tab `id`'s page if its `beforeunload` lets it, and discards the tab (D-081). */
  unload(id: number, timeoutMs: number): Promise<UnloadResult>
  /** Keeps tab `id` from being discarded (see `isHeld`); `at` is the check's time. */
  hold(id: number, reason: DiscardHold['reason'], at: number): void
}

/** How one attempt to discard a tab ended. */
export type DiscardAttempt =
  | 'discarded'
  | 'kept: unsaved input'
  | 'kept: beforeunload'
  | 'kept: unanswered'
  | 'pending'
  | 'skipped'

/**
 * Tries to discard tab `id` (D-081, D-082). Its page is asked (read-only, in an isolated
 * world) whether it has unsaved form input; a page that has some, or does not answer, is
 * held. Otherwise, if the tab still qualifies (the user may have come back to it while its
 * page was asked), the page is unloaded only if its `beforeunload` handlers let it; a page
 * that refuses is held and stays as it was.
 */
export async function attemptDiscard(
  target: DiscardTarget,
  id: number,
  at: number,
  policy: Pick<
    DiscardPolicy,
    'minBackgroundMs' | 'retryUnansweredMs' | 'inputCheckTimeoutMs' | 'unloadTimeoutMs'
  >,
): Promise<DiscardAttempt> {
  const input = await target.checkUnsavedInput(id, policy.inputCheckTimeoutMs)
  if (input === 'gone') return 'skipped'
  if (input !== 'clean') {
    target.hold(id, input, at)
    return input === 'unsaved' ? 'kept: unsaved input' : 'kept: unanswered'
  }
  const fresh = target.discardCandidates().find((tab) => tab.id === id)
  if (fresh === undefined || !isDiscardable(fresh, at, policy)) return 'skipped'
  const result = await target.unload(id, policy.unloadTimeoutMs)
  switch (result) {
    case 'unloaded':
      return 'discarded'
    case 'refused':
      target.hold(id, 'beforeunload', at)
      return 'kept: beforeunload'
    case 'timeout':
      return 'pending'
    case 'skipped':
      return 'skipped'
  }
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
  /**
   * Tabs were opened, switched or closed: memory is checked if it was not just checked and
   * no check is running.
   */
  nudge(): void
  /**
   * Checks now (after a running check ends); resolves to the number of tabs discarded.
   * `at` overrides the clock (tests: a tab's background time).
   */
  check(at?: number): Promise<number>
  dispose(): void
}

export function createTabDiscarder(options: TabDiscarderOptions): TabDiscarder {
  const policy = options.policy ?? DEFAULT_DISCARD_POLICY
  const now = options.now ?? Date.now
  const minGapMs = options.minGapMs ?? 2_000
  const platform = options.platform ?? process.platform
  let lastCheck = Number.NEGATIVE_INFINITY
  let disposed = false
  /** Read through a function: a check that awaited pages sees a later dispose. */
  const isDisposed = () => disposed
  /** Checks started and not finished yet. */
  let pending = 0
  /** Checks run one after another: each may wait for pages to answer. */
  let queue: Promise<unknown> = Promise.resolve()

  const run = async (at?: number): Promise<number> => {
    if (disposed) return 0
    const started = now()
    if (!options.enabled()) return 0
    let memory: SystemMemory
    try {
      memory = options.memory()
    } catch (error) {
      options.log.warn('could not read the system memory', { error })
      return 0
    }
    if (!isMemoryLow(memory, policy, platform)) return 0
    const when = at ?? started
    const tabs = [...options.targets()].flatMap((target) =>
      target.discardCandidates().map((tab) => ({ ...tab, target })),
    )
    const tries = pickTabsToDiscard(tabs, when, {
      ...policy,
      maxPerCheck: policy.maxAttemptsPerCheck,
    })
    let discarded = 0
    for (const tab of tries) {
      if (isDisposed() || discarded >= policy.maxPerCheck) break
      const outcome = await attemptDiscard(tab.target, tab.id, when, policy)
      if (outcome === 'discarded') discarded += 1
      else if (outcome !== 'skipped') {
        options.log.info('a tab was not discarded', { tabId: tab.id, outcome })
      }
    }
    if (discarded > 0) {
      options.log.info('discarded background tabs: memory is low', {
        discarded,
        availableMb: Math.round(availableMemory(memory, platform) / 1024),
        totalMb: Math.round(memory.total / 1024),
      })
    }
    return discarded
  }

  const check = (at?: number): Promise<number> => {
    lastCheck = now()
    pending += 1
    const result = queue
      .then(() => run(at))
      .finally(() => {
        pending -= 1
      })
    queue = result.catch(() => 0)
    return result
  }

  /** A check nobody waits for (the timer, activity); skipped while one runs. */
  const background = () => {
    if (pending > 0 || disposed) return
    check().catch((error: unknown) => {
      options.log.warn('the tab discard check failed', { error })
    })
  }

  const timer = setInterval(background, options.intervalMs ?? 30_000)
  // The timer alone never keeps the app running.
  timer.unref()

  return {
    nudge() {
      if (now() - lastCheck < minGapMs) return
      background()
    },
    check,
    dispose() {
      disposed = true
      clearInterval(timer)
    },
  }
}
