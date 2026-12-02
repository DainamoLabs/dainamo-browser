import { describe, expect, it } from 'vitest'
import {
  checkList,
  countRules,
  FILTER_LISTS,
  MAX_LIST_BYTES,
  MAX_LIST_RULES,
  MIN_LIST_RULES,
  parseListHeader,
} from './filter-lists'

const EASYLIST = { title: 'EasyList' }

/** A list with `rules` rules and the given header lines. */
function list(rules: number, header = '! Title: EasyList\n! Version: 202612020219') {
  const body = Array.from({ length: rules }, (_, i) => `||ads${String(i)}.example^`).join('\n')
  return `[Adblock Plus 2.0]\n${header}\n! Comment\n\n${body}\n`
}

describe('filter lists (D-096)', () => {
  it('names EasyList and EasyPrivacy at their canonical https URLs', () => {
    expect(FILTER_LISTS.map(({ id, title, url }) => ({ id, title, url }))).toEqual([
      { id: 'easylist', title: 'EasyList', url: 'https://easylist.to/easylist/easylist.txt' },
      {
        id: 'easyprivacy',
        title: 'EasyPrivacy',
        url: 'https://easylist.to/easylist/easyprivacy.txt',
      },
    ])
  })

  it('reads the header', () => {
    expect(parseListHeader(list(1))).toEqual({ title: 'EasyList', version: '202612020219' })
    expect(parseListHeader('[Adblock Plus]\r\n! Version: 1.2\r\n! Title: X\r\n')).toEqual({
      title: 'X',
      version: '1.2',
    })
  })

  it.each([
    ['no marker', '! Title: EasyList\n! Version: 1\n'],
    ['HTML', '<!doctype html><title>Captive portal</title>'],
    ['no version', '[Adblock Plus 2.0]\n! Title: EasyList\n'],
    ['a bad version', '[Adblock Plus 2.0]\n! Title: EasyList\n! Version: 1 2; rm\n'],
  ])('finds no header with %s', (_, text) => {
    expect(parseListHeader(text)).toBeNull()
  })

  it('counts rules, not comments, blank lines or the marker', () => {
    expect(countRules('[Adblock Plus 2.0]\n! a\n\n  \n||a^\n##.ad\n')).toBe(2)
  })

  it('accepts a plausible list', () => {
    expect(checkList(EASYLIST, list(MIN_LIST_RULES))).toEqual({
      ok: true,
      version: '202612020219',
      rules: MIN_LIST_RULES,
    })
    expect(checkList(EASYLIST, list(10), 10)).toMatchObject({ ok: true, rules: 10 })
  })

  it.each([
    ['too-large', 'x'.repeat(MAX_LIST_BYTES + 1)],
    ['binary', `${list(MIN_LIST_RULES)}\u0000`],
    ['not-a-list', '<html><body>Sign in to the Wi-Fi</body></html>'],
    ['wrong-list', list(MIN_LIST_RULES, '! Title: EasyPrivacy\n! Version: 1')],
    ['rule-count', list(MIN_LIST_RULES - 1)],
  ])('refuses %s', (reason, text) => {
    expect(checkList(EASYLIST, text)).toEqual({ ok: false, reason })
  })

  it('refuses more rules than any real list has', () => {
    expect(MAX_LIST_RULES).toBeGreaterThan(100_000)
    const many = `[Adblock Plus]\n! Title: EasyList\n! Version: 1\n${'a\n'.repeat(MAX_LIST_RULES + 1)}`
    expect(checkList(EASYLIST, many)).toEqual({ ok: false, reason: 'rule-count' })
  })
})
