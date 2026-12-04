/**
 * Screen sharing (D18, D-155 to D-159): what a page's `getDisplayMedia()` call may be offered,
 * and how the browser UI's picker names it. Pure, shared by main and the browser UI.
 */

/** What a picker row shares: a display, an app window, or another tab (its page). */
export const SHARE_SOURCE_KINDS = ['screen', 'window', 'tab'] as const
export type ShareSourceKind = (typeof SHARE_SOURCE_KINDS)[number]

/**
 * Whether the OS lets Dainamo capture screens and windows: `granted` (or no such permission
 * on this platform), `needed` (macOS Screen Recording is off or not asked yet), or
 * `unavailable` (listing them failed). Tabs never need it.
 */
export const SCREEN_ACCESS_STATES = ['granted', 'needed', 'unavailable'] as const
export type ScreenAccess = (typeof SCREEN_ACCESS_STATES)[number]

export const SCREEN_SHARE_LIMITS = {
  /** Rows per kind, so a desktop with hundreds of windows cannot flood the picker. */
  maxScreens: 16,
  maxWindows: 40,
  maxTabs: 40,
  /** A row's name (a window or tab title, a screen's name), in code points. */
  maxNameLength: 160,
  /** A tab row's host. */
  maxDetailLength: 260,
  /** Thumbnails are asked at this size and sent as JPEG data URLs no longer than this. */
  thumbnailWidth: 320,
  thumbnailHeight: 180,
  maxThumbnailLength: 80_000,
  /** An unanswered picker is cancelled after this long. */
  pickerTimeoutMs: 120_000,
  /** After the user cancels, the same page's next requests are refused this long. */
  cancelCooldownMs: 3_000,
  /** Shares remembered per tab (a page may call `getDisplayMedia()` more than once). */
  maxSharesPerTab: 8,
} as const

/** A picker row's id: opaque, issued by main per request (never a desktop source id). */
export const SHARE_SOURCE_ID_PATTERN = /^[a-z]{1,8}-[1-9]\d{0,3}$/

/** Control, format (bidi, zero-width) and line-separator characters: never in a row's name. */
const UNSAFE_NAME_CHARACTERS = /[\p{Cc}\p{Cf}\u2028\u2029]/gu

/**
 * A source's name as the picker shows it: window and tab titles are chosen by other apps and
 * by pages, so they are untrusted text. Unsafe characters dropped, whitespace collapsed, at
 * most `max` code points; `fallback` when nothing is left.
 */
export function cleanShareName(text: string, fallback: string, max: number): string {
  const cleaned = text
    .replace(/\s+/gu, ' ')
    .replace(UNSAFE_NAME_CHARACTERS, '')
    .replace(/ {2,}/g, ' ')
    .trim()
  const bounded = Array.from(cleaned).slice(0, max).join('').trim()
  return bounded === '' ? fallback : bounded
}

/** What the indicator calls a share: "your screen", "a window", "a tab". */
export function shareKindText(kind: ShareSourceKind): string {
  switch (kind) {
    case 'screen':
      return 'your screen'
    case 'window':
      return 'a window'
    case 'tab':
      return 'a tab'
  }
}
