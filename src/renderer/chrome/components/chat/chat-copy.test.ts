import { describe, expect, it } from 'vitest'
import { PAGE_UNSUPPORTED_REASONS } from '@shared/page-context'
import {
  charactersText,
  confirmationQuestion,
  pageActionNotice,
  unsupportedPageNotice,
} from './chat-copy'

describe('page action copy (P2-3)', () => {
  it('names the provider and what would be sent', () => {
    expect(confirmationQuestion('page', 'Anthropic')).toBe("Send this page's text to Anthropic?")
    expect(confirmationQuestion('selection', 'Anthropic')).toBe(
      'Send the selected text to Anthropic?',
    )
    expect(confirmationQuestion('conversation', 'Anthropic')).toContain('Anthropic')
  })

  it('explains every reason a page was not read', () => {
    for (const reason of PAGE_UNSUPPORTED_REASONS) {
      expect(unsupportedPageNotice(reason).length).toBeGreaterThan(10)
    }
    expect(pageActionNotice({ outcome: 'unsupported', reason: 'internal' })).toContain(
      "Dainamo's own pages",
    )
    expect(pageActionNotice({ outcome: 'page-changed', reason: null })).toContain('page changed')
    expect(pageActionNotice({ outcome: 'attached', reason: null })).toBeNull()
    expect(pageActionNotice({ outcome: 'needs-confirmation', reason: null })).toBeNull()
    expect(pageActionNotice('failed')).toContain('Try again')
  })

  it('counts characters', () => {
    expect(charactersText(1)).toBe('1 character')
    expect(charactersText(12345)).toBe('12,345 characters')
  })
})
