import { describe, expect, it } from 'vitest'
import {
  cleanText,
  MAX_SELECTION_QUERY_LENGTH,
  menuLabelText,
  prefix,
  selectionQuery,
} from './menu-text'

describe('menuLabelText', () => {
  it('collapses whitespace and line breaks', () => {
    expect(menuLabelText('  hello\n\n\tworld  ', 40)).toBe('hello world')
  })

  it('strips control, bidi and zero-width characters', () => {
    const spoof = 'abc\u202Egpj.exe\u200B\u0000\u0007\u2066x\u2069\uFEFF\u061C\u200Ed'
    expect(menuLabelText(spoof, 40)).toBe('abcgpj.exexd')
  })

  it('truncates long text with an ellipsis, by code point', () => {
    expect(menuLabelText('a'.repeat(50), 32)).toBe(`${'a'.repeat(31)}…`)
    expect(menuLabelText('😀'.repeat(40), 10)).toBe(`${'😀'.repeat(9)}…`)
    expect(menuLabelText('short', 32)).toBe('short')
  })

  it('doubles ampersands so they are not mnemonics', () => {
    expect(menuLabelText('Q&A && more', 40)).toBe('Q&&A &&&& more')
  })
})

describe('selectionQuery', () => {
  it('cleans and bounds the selection', () => {
    expect(selectionQuery(' a\u202E\nb ')).toBe('a b')
    expect(selectionQuery('x'.repeat(MAX_SELECTION_QUERY_LENGTH * 3))).toHaveLength(
      MAX_SELECTION_QUERY_LENGTH,
    )
  })
})

describe('cleanText', () => {
  it('keeps ordinary text, accents and scripts', () => {
    expect(cleanText('Grüße — 東京 مرحبا')).toBe('Grüße — 東京 مرحبا')
  })
})

describe('prefix', () => {
  it('keeps short text and never ends in half a surrogate pair', () => {
    expect(prefix('abc', 5)).toBe('abc')
    expect(prefix('abcdef', 3)).toBe('abc')
    expect(prefix('a😀b', 2)).toBe('a')
    expect(prefix('a😀b', 3)).toBe('a😀')
  })

  it('bounds what labels look at, still marking the cut', () => {
    // Mostly invisible characters: the label shows what the prefix holds, with an ellipsis.
    expect(menuLabelText(`ab${'\u200B'.repeat(100)}cd`, 10)).toBe('ab…')
  })
})
