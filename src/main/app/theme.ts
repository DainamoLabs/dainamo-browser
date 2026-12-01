import type { AppearanceTheme } from '@shared/settings/schema'
import type { Platform } from '@shared/platform'
import { TITLE_BAR_HEIGHT } from '@shared/window-chrome'
import type { Logger } from '../logging'
import type { SettingsService } from '../services/settings'

/** The theme in effect: the setting, with 'system' resolved by the operating system. */
export type EffectiveTheme = 'dark' | 'light'

export function effectiveTheme(setting: AppearanceTheme, systemIsDark: boolean): EffectiveTheme {
  if (setting === 'system') return systemIsDark ? 'dark' : 'light'
  return setting
}

/** Native colors painted before (or around) the browser UI and internal pages. */
export interface ThemeColors {
  /** The window background and title-bar overlay: `--surface-0`. */
  readonly frame: string
  /** The overlay's caption-button symbols (Windows, Linux): `--text-muted`. */
  readonly frameSymbol: string
  /** A tab's background before an internal page paints: `--surface-1`. */
  readonly internalPage: string
}

/**
 * Mirrors src/renderer/ui/styles/theme.css (`theme.test.ts` compares them), for what main
 * paints natively: the window background, the Windows/Linux title-bar overlay and a tab's
 * background before an internal page has painted.
 */
export const THEME_COLORS: Readonly<Record<EffectiveTheme, ThemeColors>> = {
  dark: { frame: '#0b0b0d', frameSymbol: '#a3a3aa', internalPage: '#121214' },
  light: { frame: '#e9e6e0', frameSymbol: '#58544d', internalPage: '#f6f4f0' },
}

/**
 * A private window's cooler surfaces (src/renderer/chrome/chrome.css, D-049), so its native
 * frame matches the browser UI it shows.
 */
export const PRIVATE_THEME_COLORS: Readonly<Record<EffectiveTheme, ThemeColors>> = {
  dark: { frame: '#0c0b10', frameSymbol: '#a3a3aa', internalPage: '#13121a' },
  light: { frame: '#e3e2ea', frameSymbol: '#58544d', internalPage: '#f2f1f6' },
}

/** The parts of Electron's `nativeTheme` the theme uses. */
export interface NativeThemeLike {
  themeSource: 'system' | 'light' | 'dark'
  readonly shouldUseDarkColors: boolean
  on(event: 'updated', listener: () => void): unknown
  off(event: 'updated', listener: () => void): unknown
}

/** A browser window as far as its frame colors go (structurally a `BrowserWindow`). */
export interface ThemedWindow {
  isDestroyed(): boolean
  setBackgroundColor(color: string): void
  setTitleBarOverlay(options: { color: string; symbolColor: string; height: number }): void
}

/** The native colors for the theme Chromium uses now, for a regular or private window. */
export function currentThemeColors(
  nativeTheme: Pick<NativeThemeLike, 'shouldUseDarkColors'>,
  isPrivate = false,
): ThemeColors {
  const theme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  return (isPrivate ? PRIVATE_THEME_COLORS : THEME_COLORS)[theme]
}

/** The title-bar overlay for a theme (Windows and Linux; macOS draws its traffic lights). */
export function titleBarOverlayOf(colors: ThemeColors) {
  return { color: colors.frame, symbolColor: colors.frameSymbol, height: TITLE_BAR_HEIGHT }
}

export interface ThemeDeps {
  readonly settings: Pick<SettingsService, 'get' | 'onChange'>
  readonly nativeTheme: NativeThemeLike
  /** Every open browser window, and whether it is private. */
  readonly windows: () => readonly { readonly window: ThemedWindow; readonly isPrivate: boolean }[]
  readonly platform: Platform
  readonly log: Logger
}

/**
 * Applies `appearance.theme` (D-059): Chromium's theme source follows the setting, so native
 * menus and dialogs, every renderer's `prefers-color-scheme` (the browser UI and internal
 * pages switch their tokens live) and web pages' own dark mode follow it. When the effective
 * theme changes (the setting, or the system appearance under 'system'), open windows get
 * the matching background and title-bar overlay. Returns the dispose function.
 */
export function installTheme(deps: ThemeDeps): () => void {
  const { nativeTheme, log } = deps

  const repaint = () => {
    for (const { window: win, isPrivate } of deps.windows()) {
      if (win.isDestroyed()) continue
      const colors = currentThemeColors(nativeTheme, isPrivate)
      try {
        win.setBackgroundColor(colors.frame)
        // macOS draws its own traffic lights; the overlay colors are Windows and Linux only.
        if (deps.platform !== 'darwin') win.setTitleBarOverlay(titleBarOverlayOf(colors))
      } catch (error) {
        log.warn('could not repaint a window for the theme', { error })
      }
    }
  }

  const apply = () => {
    const source = deps.settings.get('appearance.theme')
    if (nativeTheme.themeSource !== source) nativeTheme.themeSource = source
    // Electron emits `updated` only when the effective colors change; repaint regardless.
    repaint()
  }

  apply()
  nativeTheme.on('updated', repaint)
  const stopWatching = deps.settings.onChange((key) => {
    if (key === 'appearance.theme') apply()
  })
  return () => {
    nativeTheme.off('updated', repaint)
    stopWatching()
  }
}
