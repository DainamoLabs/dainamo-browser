import { describe, expect, it } from 'vitest'
import type { Platform } from '@shared/platform'
import {
  acceleratorOf,
  commandDefinitions,
  matchCommand,
  modifiersOf,
  type CommandId,
  type KeyBinding,
  type KeyInput,
} from './bindings'

const PLATFORMS: readonly Platform[] = ['darwin', 'win32', 'linux']

/** The key event a binding stands for on `platform` (US layout). */
function inputFor(binding: KeyBinding, platform: Platform): KeyInput {
  const modifiers = modifiersOf(binding, platform)
  const numpad = binding.key.startsWith('Numpad')
  return {
    type: 'keyDown',
    key: numpad ? '' : binding.key,
    code: numpad ? binding.key : '',
    ...modifiers,
  }
}

const press = (
  platform: Platform,
  key: string,
  modifiers: Partial<Omit<KeyInput, 'type' | 'key'>> = {},
): CommandId | undefined =>
  matchCommand(
    commandDefinitions(platform),
    {
      type: 'keyDown',
      key,
      code: '',
      meta: false,
      control: false,
      alt: false,
      shift: false,
      ...modifiers,
    },
    platform,
  )?.id

describe.each(PLATFORMS)('shortcuts on %s', (platform) => {
  const definitions = commandDefinitions(platform)
  const mod = platform === 'darwin' ? { meta: true } : { control: true }

  it('gives every binding to exactly one command', () => {
    for (const definition of definitions) {
      for (const binding of definition.bindings) {
        const input = inputFor(binding, platform)
        const matches = definitions.filter(
          (other) => matchCommand([other], input, platform) !== undefined,
        )
        expect(
          matches.map((m) => m.id),
          `${definition.id} ${acceleratorOf(binding)}`,
        ).toEqual([definition.id])
      }
    }
  })

  it('repeats only harmless, reversible commands while a key is held', () => {
    expect(
      definitions
        .filter((definition) => definition.repeats)
        .map((definition) => definition.id)
        .sort(),
    ).toEqual(['back', 'forward', 'next-tab', 'previous-tab', 'zoom-in', 'zoom-out'])
  })

  it('covers the plan table', () => {
    expect(press(platform, 't', mod)).toBe('new-tab')
    expect(press(platform, 'n', mod)).toBe('new-window')
    expect(press(platform, 'N', { ...mod, shift: true })).toBe('new-private-window')
    expect(press(platform, 'w', mod)).toBe('close-tab')
    expect(press(platform, 'T', { ...mod, shift: true })).toBe('reopen-closed-tab')
    expect(press(platform, 'l', mod)).toBe('focus-address-bar')
    expect(press(platform, 'F6')).toBe('focus-address-bar')
    expect(press(platform, 'r', mod)).toBe('reload')
    expect(press(platform, 'F5')).toBe('reload')
    expect(press(platform, 'R', { ...mod, shift: true })).toBe('hard-reload')
    expect(press(platform, 'Escape')).toBe('stop')
    expect(press(platform, 'Tab', { control: true })).toBe('next-tab')
    expect(press(platform, 'Tab', { control: true, shift: true })).toBe('previous-tab')
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8])
      expect(press(platform, String(n), mod)).toBe(`select-tab-${n}`)
    expect(press(platform, '9', mod)).toBe('select-last-tab')
    expect(press(platform, 'd', mod)).toBe('bookmark-tab')
    expect(press(platform, ',', mod)).toBe('show-settings')
    expect(press(platform, '=', mod)).toBe('zoom-in')
    expect(press(platform, '+', { ...mod, shift: true })).toBe(undefined) // key '+' needs code Equal
    expect(press(platform, '-', mod)).toBe('zoom-out')
    expect(press(platform, '0', mod)).toBe('zoom-reset')
    expect(press(platform, '>', { ...mod, shift: true })).toBe(undefined)
    expect(
      matchCommand(
        definitions,
        {
          type: 'keyDown',
          key: '>',
          code: 'Period',
          meta: false,
          control: false,
          alt: false,
          shift: true,
          ...mod,
        },
        platform,
      )?.id,
    ).toBe('toggle-ai-sidebar')
    // Shift makes the letter upper case.
    expect(press(platform, 'B', { ...mod, shift: true })).toBe('toggle-bookmarks-bar')
    expect(press(platform, 'b', mod)).toBeUndefined()
  })

  it("focuses the bookmarks bar with Chrome's key, never clashing with the toggle", () => {
    // Windows and Linux: Alt+Shift+B; macOS: Cmd+Option+Shift+B (Option alone types a letter).
    expect(press('win32', 'B', { alt: true, shift: true })).toBe('focus-bookmarks-bar')
    expect(press('linux', 'B', { alt: true, shift: true })).toBe('focus-bookmarks-bar')
    expect(press('darwin', 'B', { alt: true, shift: true })).toBeUndefined()
    // Option changes the letter on macOS: the physical key decides.
    expect(
      matchCommand(
        commandDefinitions('darwin'),
        {
          type: 'keyDown',
          key: 'ı',
          code: 'KeyB',
          meta: true,
          control: false,
          alt: true,
          shift: true,
        },
        'darwin',
      )?.id,
    ).toBe('focus-bookmarks-bar')
    expect(press('darwin', 'B', { meta: true, shift: true })).toBe('toggle-bookmarks-bar')
    expect(press('win32', 'B', { control: true, alt: true, shift: true })).toBeUndefined()
  })

  it('needs exact modifiers and key-down events', () => {
    expect(press(platform, 't')).toBeUndefined()
    expect(press(platform, 't', { ...mod, alt: true })).toBeUndefined()
    // AltGr arrives as Ctrl+Alt on Windows: never a Ctrl shortcut.
    expect(press(platform, 'd', { control: true, alt: true })).toBeUndefined()
    expect(
      matchCommand(
        definitions,
        {
          type: 'keyUp',
          key: 't',
          code: 'KeyT',
          meta: false,
          control: false,
          alt: false,
          shift: false,
          ...mod,
        },
        platform,
      ),
    ).toBeUndefined()
  })

  it('leaves editing and page shortcuts to the page', () => {
    for (const key of ['a', 'c', 'v', 'x', 'z', 's', 'e']) {
      expect(press(platform, key, mod), key).toBeUndefined()
    }
    expect(press(platform, 'Z', { ...mod, shift: true })).toBeUndefined()
    expect(press(platform, 'a')).toBeUndefined()
    expect(press(platform, 'Enter')).toBeUndefined()
  })
})

describe.each(PLATFORMS)('find on %s (D-037)', (platform) => {
  const definitions = commandDefinitions(platform)
  const mod = platform === 'darwin' ? { meta: true } : { control: true }

  it('binds find, next and previous; the page has them first on macOS only', () => {
    expect(press(platform, 'f', mod)).toBe('find')
    expect(press(platform, 'g', mod)).toBe('find-next')
    expect(press(platform, 'G', { ...mod, shift: true })).toBe('find-previous')
    const pageFirst = definitions.filter((definition) => definition.pageFirst).map((d) => d.id)
    expect(pageFirst).toEqual(
      platform === 'darwin' ? ['find', 'find-next', 'find-previous', 'print'] : [],
    )
  })

  it('uses F3 for next and previous outside macOS, as Chrome does', () => {
    const f3 = platform === 'darwin' ? undefined : 'find-next'
    expect(press(platform, 'F3')).toBe(f3)
    expect(press(platform, 'F3', { shift: true })).toBe(
      platform === 'darwin' ? undefined : 'find-previous',
    )
  })
})

describe.each(PLATFORMS)('print on %s (D-045)', (platform) => {
  const mod = platform === 'darwin' ? { meta: true } : { control: true }

  it('binds Cmd/Ctrl+P; the page has it first on macOS only, like find', () => {
    expect(press(platform, 'p', mod)).toBe('print')
    expect(press(platform, 'P', { ...mod, shift: true })).toBeUndefined()
    const print = commandDefinitions(platform).find((definition) => definition.id === 'print')
    expect(print?.pageFirst).toBe(platform === 'darwin')
    expect(print?.repeats).toBe(false)
  })
})

describe('platform-specific shortcuts', () => {
  it('uses Cmd on macOS with its own alternates', () => {
    expect(press('darwin', 't', { control: true })).toBeUndefined()
    expect(press('darwin', '[', { meta: true })).toBe('back')
    expect(press('darwin', ']', { meta: true })).toBe('forward')
    expect(press('darwin', 'ArrowRight', { meta: true, alt: true })).toBe('next-tab')
    expect(press('darwin', 'ArrowLeft', { meta: true, alt: true })).toBe('previous-tab')
    expect(press('darwin', 'y', { meta: true })).toBe('show-history')
    expect(press('darwin', 'H', { meta: true, shift: true })).toBe('show-history')
    expect(press('darwin', 'J', { meta: true, shift: true })).toBe('show-downloads')
    expect(press('darwin', 'j', { meta: true })).toBeUndefined()
    expect(press('darwin', 'ArrowLeft', { alt: true })).toBeUndefined()
    expect(press('darwin', 'd', { alt: true })).toBeUndefined()
  })

  it.each(['win32', 'linux'] as const)('uses Ctrl and Alt on %s', (platform) => {
    expect(press(platform, 't', { meta: true })).toBeUndefined()
    expect(press(platform, 'ArrowLeft', { alt: true })).toBe('back')
    expect(press(platform, 'ArrowRight', { alt: true })).toBe('forward')
    expect(press(platform, 'd', { alt: true })).toBe('focus-address-bar')
    expect(press(platform, 'h', { control: true })).toBe('show-history')
    // Ctrl+Y is redo on Windows and Linux.
    expect(press(platform, 'y', { control: true })).toBeUndefined()
    expect(press(platform, 'j', { control: true })).toBe('show-downloads')
    expect(press(platform, '[', { control: true })).toBeUndefined()
    expect(press(platform, 'F5', { control: true })).toBe('hard-reload')
    expect(press(platform, 'PageDown', { control: true })).toBe('next-tab')
  })
})

describe('key matching across layouts', () => {
  const mac = (key: string, code: string, extra: Partial<KeyInput> = {}) =>
    matchCommand(
      commandDefinitions('darwin'),
      {
        type: 'keyDown',
        key,
        code,
        meta: true,
        control: false,
        alt: false,
        shift: false,
        ...extra,
      },
      'darwin',
    )?.id

  it('matches shifted punctuation and AZERTY digits by physical key', () => {
    expect(mac('+', 'Equal', { shift: true })).toBe('zoom-in')
    expect(mac('&', 'Digit1')).toBe('select-tab-1')
    expect(mac('+', 'BracketRight')).toBe('zoom-in') // German layout's own + key
    expect(mac('', 'NumpadAdd')).toBe('zoom-in')
  })

  it('keeps Latin layouts on their letters but falls back for other scripts', () => {
    // Dvorak: the key labelled T is at QWERTY's K; its own T is elsewhere.
    expect(mac('t', 'KeyK')).toBe('new-tab')
    expect(mac('k', 'KeyT')).toBeUndefined()
    // Russian: the physical T key types "е".
    expect(mac('е', 'KeyT')).toBe('new-tab')
  })
})

describe('acceleratorOf', () => {
  it('writes Electron accelerators', () => {
    expect(acceleratorOf({ key: 'd', primary: true })).toBe('CmdOrCtrl+D')
    expect(acceleratorOf({ key: 't', primary: true, shift: true })).toBe('CmdOrCtrl+Shift+T')
    expect(acceleratorOf({ key: 'Tab', ctrl: true })).toBe('Ctrl+Tab')
    expect(acceleratorOf({ key: 'ArrowLeft', alt: true })).toBe('Alt+Left')
    expect(acceleratorOf({ key: 'ArrowRight', primary: true, alt: true })).toBe(
      'CmdOrCtrl+Alt+Right',
    )
    expect(acceleratorOf({ key: '+', primary: true })).toBe('CmdOrCtrl+Plus')
    expect(acceleratorOf({ key: '.', primary: true, shift: true })).toBe('CmdOrCtrl+Shift+.')
    expect(acceleratorOf({ key: 'NumpadAdd', primary: true })).toBe('CmdOrCtrl+numadd')
    expect(acceleratorOf({ key: 'F5' })).toBe('F5')
  })
})
