import { CHAT_FAILURES } from './chat'
import { TAB_LIST_LIMITS } from './tab-list'

/**
 * AI tab organization (P3-4, D-150 to D-154): the default model suggests tab groups for a
 * window's ungrouped tabs, and nothing changes until the user applies them. These are the
 * bounds every process agrees on.
 */
export const TAB_ORGANIZER_LIMITS = {
  /** Tabs offered to the model at most (the first ones in strip order). */
  maxTabs: 100,
  /** Fewer ungrouped tabs than this: nothing to organize. */
  minTabs: 2,
  /** A tab's title as sent and shown, in code points (shared with P3-2's tab list). */
  maxTitleLength: TAB_LIST_LIMITS.maxTitleLength,
  /** A tab's stripped address as sent and shown, in code points (shared, too). */
  maxAddressLength: TAB_LIST_LIMITS.maxAddressLength,
  /** Groups kept from a proposal (the rest of its tabs stay ungrouped). */
  maxGroups: 12,
  /** More groups than this in the model's answer: the answer is invalid. */
  maxRawGroups: 40,
  /** More tab numbers than this in one group of the answer: invalid. */
  maxRawTabsPerGroup: 200,
  /** A group name longer than this in the answer: invalid. */
  maxRawNameLength: 200,
  /** The model's answer is cut off (and fails) past this many UTF-16 code units. */
  maxAnswerLength: 20_000,
} as const

/** How long a suggestion may take (D-116's chat timeouts, with a shorter total). */
export const TAB_ORGANIZER_TIMEOUTS = {
  firstEventMs: 120_000,
  idleMs: 60_000,
  totalMs: 300_000,
} as const

/**
 * Why a suggestion failed: the chat's failures (D-116), plus `invalid-output` (no valid JSON
 * proposal in the answer), `no-groups` (valid, but no group with a tab that was offered),
 * `too-long` (the answer passed `maxAnswerLength`) and `busy` (too many suggestions running
 * in the app).
 */
export const TAB_ORGANIZER_FAILURES = [
  ...CHAT_FAILURES,
  'invalid-output',
  'no-groups',
  'too-long',
  'busy',
] as const
export type TabOrganizerFailure = (typeof TAB_ORGANIZER_FAILURES)[number]

/** What `tab-organizer:start` did: started, or why not. */
export const TAB_ORGANIZER_START_OUTCOMES = [
  'started',
  /** The confirmation is not the window's current one (answered, replaced or closed). */
  'stale',
  /** The model or its address changed since the card named it: the panel shows the new one. */
  'changed',
  /** Less than a second after the window's last start or apply (D-129). */
  'too-soon',
  /** Too many suggestions running at once: nothing was sent; the panel shows the error. */
  'busy',
] as const
export type TabOrganizerStartOutcome = (typeof TAB_ORGANIZER_START_OUTCOMES)[number]

/** What `tab-organizer:apply` did. */
export const TAB_ORGANIZER_APPLY_OUTCOMES = ['applied', 'stale', 'too-soon'] as const
export type TabOrganizerApplyOutcome = (typeof TAB_ORGANIZER_APPLY_OUTCOMES)[number]
