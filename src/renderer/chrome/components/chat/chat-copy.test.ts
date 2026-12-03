import { describe, expect, it } from 'vitest'
import { PAGE_UNSUPPORTED_REASONS } from '@shared/page-context'
import {
  charactersText,
  confirmationQuestion,
  consentScope,
  earlierText,
  pageActionNotice,
  researchPlanText,
  researchProgressText,
  tabAttachNotice,
  tabsText,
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

describe('tab context copy (P3-2)', () => {
  it('names the provider and the tab count for a tab list, and asks once for several', () => {
    expect(confirmationQuestion('tab-list', 'Cloud', 12)).toBe(
      'Send the titles and addresses of 12 tabs to Cloud?',
    )
    expect(confirmationQuestion('tab-list', 'Cloud', 1)).toContain('1 tab to Cloud')
    expect(confirmationQuestion('several', 'Cloud')).toBe('Send these to Cloud?')
    expect(tabsText(1500)).toBe('1,500 tabs')
  })

  it('says what "Don\'t ask again" covers', () => {
    expect(consentScope(['page-text'])).toBe('page text')
    expect(consentScope(['tab-list'])).toBe('tab lists')
    expect(consentScope(['page-text', 'tab-list'])).toBe('page text and tab lists')
  })

  it('names the kinds of earlier content that go along', () => {
    expect(earlierText(['page-text'])).toBe('Page text from earlier in this chat')
    expect(earlierText(['tab-list'])).toBe('Tab lists from earlier in this chat')
    expect(earlierText(['page-text', 'tab-list'])).toBe(
      'Page text and tab lists from earlier in this chat',
    )
  })

  it('explains every tab that was not attached', () => {
    expect(tabAttachNotice({ tabId: 1, outcome: 'attached', reason: null })).toBeNull()
    for (const outcome of ['unloaded', 'limit', 'missing', 'busy'] as const) {
      expect(tabAttachNotice({ tabId: 1, outcome, reason: null })?.length).toBeGreaterThan(10)
    }
    expect(tabAttachNotice({ tabId: 1, outcome: 'unloaded', reason: null })).toContain('Load')
    expect(tabAttachNotice({ tabId: 1, outcome: 'limit', reason: null })).toContain('8')
    expect(tabAttachNotice({ tabId: 1, outcome: 'unsupported', reason: 'internal' })).toContain(
      "Dainamo's own pages",
    )
  })
})

describe('research copy (P3-3)', () => {
  const local = {
    providerId: 'p',
    modelId: 'm',
    providerName: 'Desk',
    modelName: 'Small',
    location: 'local' as const,
  }

  it('says how many requests go, how, and to which model and where', () => {
    const one = researchPlanText({ requests: 1, perPage: false, pages: 3 }, local)
    expect(one).toContain('1 request with all 3 pages to Small')
    const several = researchPlanText({ requests: 4, perPage: true, pages: 3 }, local)
    expect(several).toContain('4 requests (one per page, then one to combine their notes)')
    const remote = researchPlanText(
      { requests: 4, perPage: true, pages: 3 },
      { ...local, providerName: 'Cloud', location: 'remote' },
    )
    expect(remote).toContain('Cloud')
  })

  it('shows which page is read, then that the answer is written', () => {
    expect(researchProgressText({ phase: 'reading', done: 0, failed: 0, total: 5 })).toBe(
      'Reading page 1 of 5…',
    )
    expect(researchProgressText({ phase: 'reading', done: 1, failed: 1, total: 5 })).toBe(
      'Reading page 3 of 5…',
    )
    expect(researchProgressText({ phase: 'reading', done: 5, failed: 0, total: 5 })).toBe(
      'Reading page 5 of 5…',
    )
    expect(researchProgressText({ phase: 'answering', done: 4, failed: 1, total: 5 })).toBe(
      'Writing the answer from 4 of 5 pages…',
    )
  })
})
