import { describe, expect, it } from 'vitest'
import {
  attachmentHost,
  attachmentUrl,
  cleanPageText,
  cutAt,
  MAX_ATTACHMENT_URL_LENGTH,
  MAX_MESSAGE_PAGE_TEXT,
  quickActionPrompt,
  QUICK_ACTIONS,
  shareBudget,
} from './page-context'

describe('page context helpers (P2-3)', () => {
  it('cleans page text: line breaks, invisible characters, blank runs', () => {
    expect(cleanPageText('  a\r\nb\rc\u2028d\u2029e\u0085f  ')).toBe('a\nb\nc\nd\ne\nf')
    expect(cleanPageText('x\u202e\u200by\u0000z\u2066\ufeff\u0007')).toBe('xyz')
    expect(cleanPageText('a   \n\n\n\n\nb\t \n')).toBe('a\n\nb')
    expect(cleanPageText('keeps\tinner  spacing')).toBe('keeps\tinner  spacing')
  })

  it('cuts without splitting a surrogate pair', () => {
    expect(cutAt('abc', 5)).toBe('abc')
    expect(cutAt('abcdef', 3)).toBe('abc')
    expect(cutAt('ab\u{1F600}c', 3)).toBe('ab')
    expect(cutAt('ab\u{1F600}c', 4)).toBe('ab\u{1F600}')
  })

  it('shows an address without its fragment, bounded', () => {
    expect(attachmentUrl('https://e.test/a?b=1#secret')).toBe('https://e.test/a?b=1')
    const long = attachmentUrl(`https://e.test/${'x'.repeat(5000)}`)
    expect(long).toHaveLength(MAX_ATTACHMENT_URL_LENGTH)
    expect(long.endsWith('…')).toBe(true)
  })

  it('has a fixed instruction per action; only the language is filled in', () => {
    for (const action of QUICK_ACTIONS) {
      expect(quickActionPrompt(action, 'German').length).toBeGreaterThan(10)
    }
    expect(quickActionPrompt('translate', 'German')).toBe(
      'Translate the selected text into German. Reply with the translation only.',
    )
    expect(quickActionPrompt('explain', 'German')).not.toContain('German')
  })
})

describe('several pages share one budget (P3-2, D-141)', () => {
  it('keeps short texts whole and splits the rest evenly', () => {
    expect(shareBudget([], 100)).toEqual([])
    expect(shareBudget([40], 100)).toEqual([40])
    expect(shareBudget([400], 100)).toEqual([100])
    expect(shareBudget([10, 400, 400], 100)).toEqual([10, 45, 45])
    expect(shareBudget([400, 10, 30, 400], 100)).toEqual([30, 10, 30, 30])
    // Input order is kept; the sum never passes the budget.
    const caps = shareBudget([60_000, 60_000, 5_000, 60_000], MAX_MESSAGE_PAGE_TEXT)
    expect(caps).toEqual([31_666, 31_667, 5_000, 31_667])
    expect(caps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(MAX_MESSAGE_PAGE_TEXT)
  })

  it('one page keeps its own bound (60,000 is below the budget)', () => {
    expect(shareBudget([60_000], MAX_MESSAGE_PAGE_TEXT)).toEqual([60_000])
    expect(shareBudget([60_000, 40_000], MAX_MESSAGE_PAGE_TEXT)).toEqual([60_000, 40_000])
  })

  it('names a host, or nothing', () => {
    expect(attachmentHost('https://a.example:8443/x?y')).toBe('a.example:8443')
    expect(attachmentHost('not a url')).toBe('')
  })
})
