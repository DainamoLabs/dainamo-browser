import { describe, expect, it, vi } from 'vitest'
import type { Platform } from '@shared/platform'
import { commandDefinitions } from './bindings'
import type { CommandRegistry } from './command-registry'
import { dispatchKeyPress, type KeyPress, type ShortcutTarget } from './keyboard-dispatcher'

function setup(target: ShortcutTarget, platform: Platform = 'darwin') {
  const run = vi.fn<CommandRegistry['run']>(() => true)
  const registry = { platform, definitions: commandDefinitions(platform), run }
  const press = (input: Partial<KeyPress>) => {
    const event = { preventDefault: vi.fn() }
    const consumed = dispatchKeyPress(
      event,
      {
        type: 'keyDown',
        key: '',
        code: '',
        meta: false,
        control: false,
        alt: false,
        shift: false,
        isAutoRepeat: false,
        isComposing: false,
        ...input,
      },
      { registry, target, windowId: () => 7 },
    )
    return { consumed, prevented: event.preventDefault.mock.calls.length > 0 }
  }
  return { run, press }
}

describe('keyboard dispatcher', () => {
  it('consumes browser shortcuts from a page so it can neither see nor block them', () => {
    const { run, press } = setup('tab')
    expect(press({ key: 't', code: 'KeyT', meta: true })).toEqual({
      consumed: true,
      prevented: true,
    })
    expect(run).toHaveBeenCalledWith('new-tab', { windowId: 7, from: 'tab' }, 'keyboard')
  })

  it('works the same from the browser UI', () => {
    const { run, press } = setup('browser-ui', 'linux')
    expect(press({ key: 'l', code: 'KeyL', control: true }).prevented).toBe(true)
    expect(run).toHaveBeenCalledWith(
      'focus-address-bar',
      { windowId: 7, from: 'browser-ui' },
      'keyboard',
    )
  })

  it('leaves other keys to the page', () => {
    const { run, press } = setup('tab')
    for (const input of [
      { key: 'a', code: 'KeyA' },
      { key: 'f', code: 'KeyF', meta: true },
      { key: 's', code: 'KeyS', meta: true },
      { key: 'c', code: 'KeyC', meta: true },
    ]) {
      expect(press(input)).toEqual({ consumed: false, prevented: false })
    }
    expect(press({ type: 'keyUp', key: 't', code: 'KeyT', meta: true }).prevented).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('leaves find keys to the page and its menu accelerators on macOS (D-037)', () => {
    for (const target of ['tab', 'browser-ui'] as const) {
      const { run, press } = setup(target)
      for (const input of [
        { key: 'f', code: 'KeyF', meta: true },
        { key: 'g', code: 'KeyG', meta: true },
        { key: 'G', code: 'KeyG', meta: true, shift: true },
      ]) {
        expect(press(input)).toEqual({ consumed: false, prevented: false })
      }
      expect(run).not.toHaveBeenCalled()
    }
  })

  it.each(['win32', 'linux'] as const)('reserves the find keys on %s (D-037)', (platform) => {
    const { run, press } = setup('tab', platform)
    expect(press({ key: 'f', code: 'KeyF', control: true })).toEqual({
      consumed: true,
      prevented: true,
    })
    expect(run).toHaveBeenLastCalledWith('find', { windowId: 7, from: 'tab' }, 'keyboard')
    expect(press({ key: 'F3', code: 'F3' }).prevented).toBe(true)
    expect(run).toHaveBeenLastCalledWith('find-next', { windowId: 7, from: 'tab' }, 'keyboard')
    expect(press({ key: 'F3', code: 'F3', shift: true }).prevented).toBe(true)
    expect(run).toHaveBeenLastCalledWith('find-previous', { windowId: 7, from: 'tab' }, 'keyboard')
  })

  it('stops loading on Esc from a page but still gives the page the key', () => {
    const tab = setup('tab')
    expect(tab.press({ key: 'Escape', code: 'Escape' })).toEqual({
      consumed: false,
      prevented: false,
    })
    expect(tab.run).toHaveBeenCalledWith('stop', { windowId: 7, from: 'tab' }, 'keyboard')
    // In the browser UI, Esc belongs to the address bar and dialogs.
    const ui = setup('browser-ui')
    ui.press({ key: 'Escape', code: 'Escape' })
    expect(ui.run).not.toHaveBeenCalled()
  })

  it('leaves keys to an active IME composition', () => {
    const { run, press } = setup('tab')
    expect(press({ key: 'Escape', code: 'Escape', isComposing: true })).toEqual({
      consumed: false,
      prevented: false,
    })
    expect(press({ key: 'F5', code: 'F5', isComposing: true }).prevented).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('repeats only commands meant to repeat while a key is held', () => {
    const { run, press } = setup('tab')
    expect(press({ key: 't', code: 'KeyT', meta: true, isAutoRepeat: true }).prevented).toBe(true)
    // Holding Cmd+W must not close every tab and then the window.
    expect(press({ key: 'w', code: 'KeyW', meta: true, isAutoRepeat: true }).prevented).toBe(true)
    expect(run).not.toHaveBeenCalled()
    press({ key: 'Tab', code: 'Tab', control: true, isAutoRepeat: true })
    expect(run).toHaveBeenCalledWith('next-tab', { windowId: 7, from: 'tab' }, 'keyboard')
  })
})
