import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AppearanceTheme, SettingKey } from '@shared/settings/schema'
import { testLogger } from '../storage/testing'
import {
  currentThemeColors,
  effectiveTheme,
  installTheme,
  PRIVATE_THEME_COLORS,
  THEME_COLORS,
  type NativeThemeLike,
  type ThemedWindow,
} from './theme'

describe('effectiveTheme', () => {
  it('uses the chosen theme, or the system appearance for "system"', () => {
    expect(effectiveTheme('dark', false)).toBe('dark')
    expect(effectiveTheme('light', true)).toBe('light')
    expect(effectiveTheme('system', true)).toBe('dark')
    expect(effectiveTheme('system', false)).toBe('light')
  })
})

describe('THEME_COLORS', () => {
  /** The token values of theme.css's dark (`:root`) and light (media query) blocks. */
  const tokens = (() => {
    const css = readFileSync(
      join(import.meta.dirname, '../../renderer/ui/styles/theme.css'),
      'utf8',
    )
    const lightStart = css.indexOf('@media (prefers-color-scheme: light)')
    const read = (block: string, name: string) =>
      new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`).exec(block)?.[1]
    const dark = css.slice(0, lightStart)
    const light = css.slice(lightStart)
    return {
      dark: (name: string) => read(dark, name),
      light: (name: string) => read(light, name),
    }
  })()

  it('mirrors a private window’s surfaces from chrome.css', () => {
    const css = readFileSync(join(import.meta.dirname, '../../renderer/chrome/chrome.css'), 'utf8')
    const lightStart = css.indexOf('@media (prefers-color-scheme: light)')
    const read = (block: string, name: string) =>
      new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`).exec(block)?.[1]
    for (const [theme, block] of [
      ['dark', css.slice(0, lightStart)],
      ['light', css.slice(lightStart)],
    ] as const) {
      expect(PRIVATE_THEME_COLORS[theme], theme).toEqual({
        frame: read(block, 'surface-0'),
        frameSymbol: THEME_COLORS[theme].frameSymbol,
        internalPage: read(block, 'surface-1'),
      })
    }
  })

  it('mirrors the frame and page colors of theme.css', () => {
    for (const theme of ['dark', 'light'] as const) {
      expect(THEME_COLORS[theme], theme).toEqual({
        frame: tokens[theme]('surface-0'),
        frameSymbol: tokens[theme]('text-muted'),
        internalPage: tokens[theme]('surface-1'),
      })
    }
  })
})

function fakeNativeTheme(systemIsDark: boolean) {
  const listeners = new Set<() => void>()
  let source: NativeThemeLike['themeSource'] = 'system'
  let system = systemIsDark
  const theme: NativeThemeLike = {
    get themeSource() {
      return source
    },
    set themeSource(value) {
      source = value
    },
    get shouldUseDarkColors() {
      return source === 'system' ? system : source === 'dark'
    },
    on: (_event, listener) => listeners.add(listener),
    off: (_event, listener) => listeners.delete(listener),
  }
  return {
    theme,
    listeners,
    /** The operating system switched its appearance. */
    setSystem(dark: boolean) {
      system = dark
      for (const listener of listeners) listener()
    },
  }
}

function fakeSettings(initial: AppearanceTheme) {
  let theme = initial
  const listeners = new Set<(key: SettingKey) => void>()
  return {
    get: vi.fn(() => theme) as unknown as (key: 'appearance.theme') => AppearanceTheme,
    onChange: (listener: (key: SettingKey) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set(value: AppearanceTheme) {
      theme = value
      for (const listener of listeners) listener('appearance.theme')
    },
    listeners,
  }
}

function fakeWindow() {
  const painted: { background?: string; overlay?: string } = {}
  const win: ThemedWindow = {
    isDestroyed: () => false,
    setBackgroundColor: (color) => {
      painted.background = color
    },
    setTitleBarOverlay: ({ color }) => {
      painted.overlay = color
    },
  }
  return { win, painted }
}

const setup = (setting: AppearanceTheme, systemIsDark: boolean, platform: 'darwin' | 'win32') => {
  const native = fakeNativeTheme(systemIsDark)
  const settings = fakeSettings(setting)
  const window = fakeWindow()
  const privateWindow = fakeWindow()
  const dispose = installTheme({
    settings: settings as unknown as Parameters<typeof installTheme>[0]['settings'],
    nativeTheme: native.theme,
    windows: () => [
      { window: window.win, isPrivate: false },
      { window: privateWindow.win, isPrivate: true },
    ],
    platform,
    log: testLogger(),
  })
  return { native, settings, window, privateWindow, dispose }
}

describe('installTheme', () => {
  it('sets Chromium’s theme source from the setting and repaints windows', () => {
    const { native, settings, window } = setup('light', true, 'win32')
    expect(native.theme.themeSource).toBe('light')
    expect(window.painted).toEqual({
      background: THEME_COLORS.light.frame,
      overlay: THEME_COLORS.light.frame,
    })
    settings.set('dark')
    expect(native.theme.themeSource).toBe('dark')
    expect(window.painted.background).toBe(THEME_COLORS.dark.frame)
    expect(window.painted.overlay).toBe(THEME_COLORS.dark.frame)
  })

  it('follows the system appearance under "system"', () => {
    const { native, window } = setup('system', false, 'win32')
    expect(native.theme.themeSource).toBe('system')
    expect(currentThemeColors(native.theme)).toBe(THEME_COLORS.light)
    expect(window.painted.background).toBe(THEME_COLORS.light.frame)
    native.setSystem(true)
    expect(window.painted.background).toBe(THEME_COLORS.dark.frame)
  })

  it('paints private windows with their own surfaces in both themes', () => {
    const { settings, privateWindow } = setup('light', true, 'win32')
    expect(privateWindow.painted).toEqual({
      background: PRIVATE_THEME_COLORS.light.frame,
      overlay: PRIVATE_THEME_COLORS.light.frame,
    })
    settings.set('dark')
    expect(privateWindow.painted.background).toBe(PRIVATE_THEME_COLORS.dark.frame)
    expect(privateWindow.painted.overlay).toBe(PRIVATE_THEME_COLORS.dark.frame)
  })

  it('leaves the title-bar overlay to macOS', () => {
    const { window } = setup('light', true, 'darwin')
    expect(window.painted).toEqual({ background: THEME_COLORS.light.frame })
  })

  it('stops listening when disposed', () => {
    const { native, settings, dispose } = setup('dark', true, 'win32')
    dispose()
    expect(native.listeners.size).toBe(0)
    expect(settings.listeners.size).toBe(0)
  })
})
