import { describe, expect, it } from 'vitest'
import { uiLanguageName } from './ui-language'

describe('the UI language "Translate to" names (D-123)', () => {
  it.each([
    ['de-AT', 'German'],
    ['fr', 'French'],
    ['en-US', 'English'],
    ['ja', 'Japanese'],
    ['', 'English'],
    ['not a locale', 'English'],
    ['qaa', 'English'],
  ])('%s is %s', (locale, name) => {
    expect(uiLanguageName(locale)).toBe(name)
  })
})
