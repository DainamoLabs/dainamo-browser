/**
 * Tab groups (D7, D-064): a named, coloured run of tabs in one window's strip. Main owns
 * them; these are the values every process agrees on.
 */

/** The fixed palette, as in Chrome. Each name maps to a theme token (`--group-<name>`). */
export const TAB_GROUP_COLORS = [
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
] as const

export type TabGroupColor = (typeof TAB_GROUP_COLORS)[number]

/** Menu names of the colours. */
export const TAB_GROUP_COLOR_LABELS: Readonly<Record<TabGroupColor, string>> = {
  grey: 'Grey',
  blue: 'Blue',
  red: 'Red',
  yellow: 'Yellow',
  green: 'Green',
  pink: 'Pink',
  purple: 'Purple',
  cyan: 'Cyan',
}

/** Longest group name kept (Chrome has no limit; a chip shows about 20 characters). */
export const MAX_TAB_GROUP_NAME_LENGTH = 50

export function isTabGroupColor(value: unknown): value is TabGroupColor {
  return (TAB_GROUP_COLORS as readonly unknown[]).includes(value)
}

/** Control, bidi and zero-width characters, and line breaks: never part of a group name. */
const UNSAFE_NAME_CHARACTERS = /[\p{Cc}\p{Cf}\u2028\u2029]/gu

/**
 * A group name as stored and shown: unsafe characters dropped, whitespace collapsed and
 * trimmed, at most `MAX_TAB_GROUP_NAME_LENGTH` code points (never splitting a surrogate pair).
 * An empty name is allowed: the chip then shows only its colour.
 */
export function cleanTabGroupName(name: string): string {
  const cleaned = name.replace(UNSAFE_NAME_CHARACTERS, '').replace(/\s+/gu, ' ').trim()
  return Array.from(cleaned).slice(0, MAX_TAB_GROUP_NAME_LENGTH).join('').trim()
}

/**
 * The colour for a new group: the first one no group of the window uses yet, else the
 * palette in turn (as Chrome does).
 */
export function nextTabGroupColor(used: readonly TabGroupColor[]): TabGroupColor {
  const free = TAB_GROUP_COLORS.find((color) => !used.includes(color))
  return free ?? TAB_GROUP_COLORS[used.length % TAB_GROUP_COLORS.length] ?? 'grey'
}
