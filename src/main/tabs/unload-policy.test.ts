import { describe, expect, it } from 'vitest'
import {
  activatesPage,
  choseLeave,
  LEAVE_DIALOG,
  LEAVE_RESPONSE,
  PENDING_LEAVE_MS,
  pendingLeave,
  unloadVerdict,
  type UnloadState,
} from './unload-policy'

const state = (changes: Partial<UnloadState> = {}): UnloadState => ({
  purpose: 'user',
  userActed: true,
  pageWasActive: false,
  bypass: false,
  ...changes,
})

describe('unloadVerdict', () => {
  it('lets a page the user never acted on unload anyway (the gesture rule)', () => {
    expect(unloadVerdict(state({ userActed: false }))).toBe('proceed')
    expect(unloadVerdict(state({ purpose: 'leave', userActed: false }))).toBe('proceed')
    // Activation the page got without main seeing input does not count outside discards:
    // closing the tab may have given it that activation.
    expect(unloadVerdict(state({ userActed: false, pageWasActive: true }))).toBe('proceed')
  })

  it('asks the user about a page they acted on, unless they already chose Leave', () => {
    expect(unloadVerdict(state())).toBe('ask')
    expect(unloadVerdict(state({ purpose: 'leave' }))).toBe('ask')
    expect(unloadVerdict(state({ bypass: true }))).toBe('proceed')
    expect(unloadVerdict(state({ purpose: 'leave', bypass: true }))).toBe('proceed')
  })

  it('discards an untouched page, keeps a used one and never asks', () => {
    expect(unloadVerdict(state({ purpose: 'discard', userActed: false }))).toBe('proceed')
    expect(unloadVerdict(state({ purpose: 'discard' }))).toBe('keep')
    // Activation seen before the unload started (e.g. input in a cross-origin frame).
    expect(
      unloadVerdict(state({ purpose: 'discard', userActed: false, pageWasActive: true })),
    ).toBe('keep')
    expect(unloadVerdict(state({ purpose: 'discard', bypass: true }))).toBe('keep')
  })
})

describe('pendingLeave', () => {
  const action = { kind: 'reload', bypassCache: false } as const

  it('matches an objection to a browser action recorded just before', () => {
    expect(pendingLeave({ action, at: 1000 }, 1000)).toBe(action)
    expect(pendingLeave({ action, at: 1000 }, 1000 + PENDING_LEAVE_MS)).toBe(action)
    expect(pendingLeave({ action, at: 1000 }, 1001 + PENDING_LEAVE_MS)).toBeNull()
    expect(pendingLeave({ action, at: 1000 }, 999)).toBeNull()
    expect(pendingLeave(null, 1000)).toBeNull()
  })
})

describe('the Leave site? box', () => {
  it('has fixed text, Stay as default and cancel, and only Leave leaves', () => {
    expect(LEAVE_DIALOG.buttons[LEAVE_RESPONSE]).toBe('Leave')
    expect(LEAVE_DIALOG.buttons[LEAVE_DIALOG.defaultId]).toBe('Stay')
    expect(LEAVE_DIALOG.buttons[LEAVE_DIALOG.cancelId]).toBe('Stay')
    expect(LEAVE_DIALOG.detail).toBe('Changes you made may not be saved.')
    expect(choseLeave(LEAVE_RESPONSE)).toBe(true)
    for (const other of [1, -1, undefined, '0']) expect(choseLeave(other)).toBe(false)
  })
})

describe('activatesPage', () => {
  it('counts what gives a page user activation in Chromium', () => {
    expect(activatesPage({ type: 'mouseDown' })).toBe(true)
    expect(activatesPage({ type: 'touchEnd' })).toBe(true)
    expect(activatesPage({ type: 'gestureTap' })).toBe(true)
    for (const key of ['a', 'Enter', 'Tab', 'ArrowDown', 'F5', ' ']) {
      expect(activatesPage({ type: 'rawKeyDown', key })).toBe(true)
      expect(activatesPage({ type: 'keyDown', key })).toBe(true)
    }
    // A key press of an unknown key counts (the safe side).
    expect(activatesPage({ type: 'keyDown' })).toBe(true)
  })

  it('ignores modifier keys alone (the Cmd of Cmd+W), Escape, and other events', () => {
    for (const key of ['Meta', 'Shift', 'Control', 'Alt', 'AltGraph', 'CapsLock', 'Fn', 'Escape']) {
      expect(activatesPage({ type: 'rawKeyDown', key })).toBe(false)
      expect(activatesPage({ type: 'keyDown', key })).toBe(false)
    }
    for (const type of ['mouseUp', 'mouseMove', 'mouseWheel', 'touchStart', 'keyUp', 'char']) {
      expect(activatesPage({ type, key: 'a' })).toBe(false)
    }
  })
})
