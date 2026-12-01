import { describe, expect, it } from 'vitest'
import { isTyping } from './typing'

describe('isTyping', () => {
  it('counts characters, editing keys, composition and Cmd/Ctrl shortcuts (paste, cut)', () => {
    expect(isTyping({ type: 'char' })).toBe(true)
    expect(isTyping({ type: 'keyDown', key: 'd', modifiers: [] })).toBe(true)
    expect(isTyping({ type: 'rawKeyDown', key: 'é' })).toBe(true)
    expect(isTyping({ type: 'rawKeyDown', key: 'Backspace' })).toBe(true)
    expect(isTyping({ type: 'keyDown', key: 'Process', isComposing: true })).toBe(true)
    expect(isTyping({ type: 'keyDown', key: 'v', modifiers: ['meta'] })).toBe(true)
    expect(isTyping({ type: 'rawKeyDown', modifiers: ['control', 'shift'] })).toBe(true)
  })

  it('ignores navigation keys, key releases and the mouse', () => {
    expect(isTyping({ type: 'keyDown' })).toBe(false)
    expect(isTyping({ type: 'rawKeyDown', key: 'ArrowDown', modifiers: ['shift'] })).toBe(false)
    expect(isTyping({ type: 'keyDown', key: 'Tab' })).toBe(false)
    expect(isTyping({ type: 'keyUp', key: 'a', modifiers: ['meta'] })).toBe(false)
    expect(isTyping({ type: 'mouseDown', modifiers: ['control'] })).toBe(false)
  })
})
