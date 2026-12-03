import { describe, expect, it } from 'vitest'
import {
  attachmentUrl,
  cleanPageText,
  cutAt,
  MAX_ATTACHMENT_URL_LENGTH,
  quickActionPrompt,
  QUICK_ACTIONS,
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
