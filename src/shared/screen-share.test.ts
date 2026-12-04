import { describe, expect, it } from 'vitest'
import { cleanShareName, SHARE_SOURCE_ID_PATTERN, shareKindText } from './screen-share'

describe('cleanShareName', () => {
  it('drops control, bidi and zero-width characters and collapses whitespace', () => {
    expect(cleanShareName('  Bank\u202E \u0000 login\n\t page\u200B ', 'x', 100)).toBe(
      'Bank login page',
    )
  })

  it('bounds by code points and falls back when nothing is left', () => {
    expect(cleanShareName('😀'.repeat(10), 'x', 3)).toBe('😀😀😀')
    expect(cleanShareName('\u202E\u0000 ', 'Untitled window', 10)).toBe('Untitled window')
  })
})

describe('share source ids', () => {
  it('accepts only main’s opaque row ids', () => {
    for (const id of ['screen-1', 'window-40', 'tab-9999']) {
      expect(SHARE_SOURCE_ID_PATTERN.test(id)).toBe(true)
    }
    for (const id of ['screen:1:0', 'window:42:0', 'tab-0', 'tab-', 'TAB-1', 'tab-10000', '']) {
      expect(SHARE_SOURCE_ID_PATTERN.test(id)).toBe(false)
    }
  })

  it('names the kinds', () => {
    expect(shareKindText('screen')).toBe('your screen')
    expect(shareKindText('window')).toBe('a window')
    expect(shareKindText('tab')).toBe('a tab')
  })
})
