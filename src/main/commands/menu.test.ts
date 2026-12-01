import type { MenuItemConstructorOptions } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { Platform } from '@shared/platform'
import { testLogger } from '../storage/testing'
import { createCommandRegistry, type CommandHandlers } from './command-registry'
import { applicationMenuTemplate } from './menu'
import { MAX_LISTED_WINDOWS, windowListItems, type ListedWindow } from './window-menu'

// menu.ts builds the menu with Electron at install time only; the template is pure.
vi.mock('electron', () => ({ app: {}, Menu: {} }))

const registry = (platform: Platform) =>
  createCommandRegistry({
    platform,
    handlers: new Proxy({} as CommandHandlers, { get: () => () => undefined }),
    log: testLogger(),
  })

const WINDOWS: ListedWindow[] = [
  { id: 7, title: 'Second — Dainamo Browser', isPrivate: false, isFocused: true },
  { id: 3, title: 'First — Dainamo Browser', isPrivate: false, isFocused: false },
  { id: 9, title: 'Secret page — Dainamo Browser (Private)', isPrivate: true, isFocused: false },
]

const windowMenu = (template: MenuItemConstructorOptions[]) =>
  template.find((menu) => menu.label === 'Window')

const submenuOf = (menu: MenuItemConstructorOptions | undefined) =>
  (menu?.submenu ?? []) as MenuItemConstructorOptions[]

describe('applicationMenuTemplate', () => {
  it('lists open windows in the Window menu on Windows and Linux', () => {
    for (const platform of ['win32', 'linux'] as const) {
      const focusWindow = vi.fn()
      const template = applicationMenuTemplate(registry(platform), {
        isPackaged: true,
        windows: WINDOWS,
        focusWindow,
      })
      const items = submenuOf(windowMenu(template))
      const listed = items.filter((item) => (item.id ?? '').startsWith('window-'))
      expect(
        listed.map((item) => [item.label, item.checked]),
        platform,
      ).toEqual([
        ['First — Dainamo Browser', false],
        ['Second — Dainamo Browser', true],
        ['Private window 1', false],
      ])
      // A separator between the tab commands and the list.
      const first = listed[0]
      expect(first === undefined ? undefined : items[items.indexOf(first) - 1]?.type).toBe(
        'separator',
      )
      ;(listed[2]?.click as () => void)()
      expect(focusWindow).toHaveBeenCalledWith(9)
      expect(windowMenu(template)?.role).toBeUndefined()
    }
  })

  it('leaves the list to macOS’s windowMenu role', () => {
    const template = applicationMenuTemplate(registry('darwin'), {
      isPackaged: true,
      windows: WINDOWS,
      focusWindow: () => undefined,
    })
    const menu = windowMenu(template)
    expect(menu?.role).toBe('windowMenu')
    expect(submenuOf(menu).some((item) => (item.id ?? '').startsWith('window-'))).toBe(false)
  })

  it('has a Develop menu only in unpackaged builds', () => {
    const labels = (isPackaged: boolean) =>
      applicationMenuTemplate(registry('linux'), {
        isPackaged,
        windows: [],
        focusWindow: () => undefined,
      }).map((menu) => menu.label)
    expect(labels(false)).toContain('Develop')
    expect(labels(true)).not.toContain('Develop')
  })
})

describe('windowListItems', () => {
  it('shows page titles as plain one-line labels, and never a private window’s', () => {
    const items = windowListItems(
      [
        { id: 1, title: 'A & B‮\n evil — Dainamo Browser', isPrivate: false, isFocused: false },
        { id: 2, title: 'Private page', isPrivate: true, isFocused: false },
        { id: 5, title: 'Other private page', isPrivate: true, isFocused: true },
        { id: 3, title: '', isPrivate: false, isFocused: false },
        { id: 4, title: 'x'.repeat(500), isPrivate: false, isFocused: false },
      ],
      () => undefined,
    )
    expect(items.map((item) => item.label)).toEqual([
      'A && B evil — Dainamo Browser',
      'Private window 1',
      'Dainamo Browser',
      `${'x'.repeat(69)}…`,
      'Private window 2',
    ])
    expect(items.every((item) => item.type === 'checkbox')).toBe(true)
  })

  it('lists a bounded number of windows', () => {
    const many = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      title: `W${String(i)}`,
      isPrivate: false,
      isFocused: false,
    }))
    expect(windowListItems(many, () => undefined)).toHaveLength(MAX_LISTED_WINDOWS)
  })
})
