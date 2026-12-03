import { z } from 'zod'
import {
  SEARCH_ENGINE_IDS,
  SEARCH_ENGINES,
  isValidSearchTemplate,
  type SearchEngine,
} from '../search-engines'

/**
 * Every user setting, with its schema and default (docs/architecture.md, "Storage").
 *
 * Settings are stored one row per key, so each key is validated on its own: a value that is
 * corrupt, or no longer valid after an upgrade, falls back to its default without resetting
 * any other setting. Keys are never renamed in place; add a new key and migrate instead.
 */
const searchEngineSetting = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('preset'), id: z.enum(SEARCH_ENGINE_IDS) }),
  z.strictObject({
    kind: z.literal('custom'),
    name: z.string().trim().min(1).max(64),
    template: z.string().refine(isValidSearchTemplate, 'invalid search template'),
  }),
])

export type SearchEngineSetting = z.infer<typeof searchEngineSetting>

/** The `appearance.theme` choices; 'system' follows the operating system. */
export const APPEARANCE_THEMES = ['dark', 'light', 'system'] as const

export type AppearanceTheme = (typeof APPEARANCE_THEMES)[number]

/** Bounds of the AI sidebar's width in CSS px (the browser UI also keeps the page usable). */
export const AI_SIDEBAR_WIDTH = { min: 280, max: 560, default: 360 } as const

interface SettingDefinition<T> {
  readonly schema: z.ZodType<T>
  readonly default: T
}

const define = <T>(schema: z.ZodType<T>, fallback: NoInfer<T>): SettingDefinition<T> => ({
  schema,
  default: fallback,
})

export const SETTINGS = {
  /** The address bar's search engine. */
  'search.engine': define<SearchEngineSetting>(searchEngineSetting, {
    kind: 'preset',
    id: 'duckduckgo',
  }),
  /** What a launch opens (M8). */
  'startup.behavior': define(z.enum(['new-tab', 'restore']), 'new-tab'),
  /** New-tab page sections (M6). */
  'newTab.showShortcuts': define(z.boolean(), true),
  'newTab.showAiElements': define(z.boolean(), true),
  'newTab.showWallpaper': define(z.boolean(), false),
  /** Downloads (M8); a null directory means the system Downloads folder. */
  'downloads.askWhereToSave': define(z.boolean(), false),
  'downloads.directory': define(z.string().min(1).max(4096).nullable(), null),
  /**
   * The browser's theme (D-059): dark, light, or the operating system's appearance. It sets
   * Chromium's theme source, so every renderer's `prefers-color-scheme` (pages included),
   * native menus and dialogs follow it.
   */
  'appearance.theme': define(z.enum(APPEARANCE_THEMES), 'dark'),
  /** The AI sidebar (M9): shown in every window, collapsed by default; width in CSS px. */
  'aiSidebar.open': define(z.boolean(), false),
  'aiSidebar.width': define(
    z.number().int().min(AI_SIDEBAR_WIDTH.min).max(AI_SIDEBAR_WIDTH.max),
    AI_SIDEBAR_WIDTH.default,
  ),
  /** The bookmarks bar under the toolbar (D5): hidden until the user shows it (D-054). */
  'bookmarksBar.visible': define(z.boolean(), false),
  /**
   * The folder last chosen in the star's editor, where the next new bookmark goes (D-054);
   * null (or a folder that is gone) means the bookmarks bar. Written by main only.
   */
  'bookmarks.lastFolder': define(z.number().int().positive().nullable(), null),
  /** Discard background tabs when the system is low on memory (D7, D-066). */
  'performance.discardTabs': define(z.boolean(), true),
  /** Block ads and trackers with the bundled filter lists (D15, D-095). */
  'adblock.enabled': define(z.boolean(), true),
  /**
   * Download the filter lists from their authors once a day (D-096). Off by default: Dainamo
   * sends nothing on its own until the user turns this on.
   */
  'adblock.updateLists': define(z.boolean(), false),
  /** Offer to save passwords typed into sites (D17). Off: nothing is captured or offered. */
  'passwords.offerToSave': define(z.boolean(), true),
  /**
   * Save regular windows' AI sidebar chats to the profile (P3-1, D-139). Off: nothing new is
   * written or listed, and chats are gone when their window closes; what is stored stays
   * until deleted. Private windows never save, whatever this says.
   */
  'ai.saveConversations': define(z.boolean(), true),
} as const

export type SettingKey = keyof typeof SETTINGS

export type Settings = {
  readonly [K in SettingKey]: (typeof SETTINGS)[K]['default']
}

export const SETTING_KEYS = Object.keys(SETTINGS) as unknown as readonly [
  SettingKey,
  ...SettingKey[],
]

/** Every setting as one object, each key validated by its own schema (IPC snapshots). */
export const settingsSchema = z.strictObject(
  Object.fromEntries(SETTING_KEYS.map((key) => [key, SETTINGS[key].schema])),
) as unknown as z.ZodType<Settings>

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTINGS, key)
}

export function defaultSettings(): Settings {
  return Object.fromEntries(
    SETTING_KEYS.map((key) => [key, structuredClone(SETTINGS[key].default)]),
  ) as Settings
}

/** The search engine a `search.engine` setting selects. */
export function resolveSearchEngine(setting: SearchEngineSetting): SearchEngine {
  return setting.kind === 'preset'
    ? SEARCH_ENGINES[setting.id]
    : { id: 'custom', name: setting.name, template: setting.template }
}
