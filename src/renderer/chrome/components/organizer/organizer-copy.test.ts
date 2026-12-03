import { describe, expect, it } from 'vitest'
import { TAB_ORGANIZER_FAILURES } from '@shared/tab-organizer'
import { confirmationText, groupsText, organizerFailureCopy, tabsText } from './organizer-copy'

describe('organizer copy', () => {
  it('counts tabs and groups', () => {
    expect(tabsText(1)).toBe('1 tab')
    expect(tabsText(3)).toBe('3 tabs')
    expect(groupsText(1)).toBe('1 group')
    expect(groupsText(2)).toBe('2 groups')
  })

  it('names the provider and what goes in the confirmation', () => {
    expect(confirmationText(12, 'OpenAI')).toBe(
      'Send the titles and addresses of 12 tabs to OpenAI?',
    )
  })

  it('has words for every failure', () => {
    const model = { providerName: 'Ollama', modelName: 'llama3', location: 'local' as const }
    for (const failure of TAB_ORGANIZER_FAILURES) {
      const copy = organizerFailureCopy(failure, model)
      expect(copy.title, failure).not.toBe('')
      expect(organizerFailureCopy(failure, null).title, failure).not.toBe('')
    }
    expect(organizerFailureCopy('invalid-output', model).title).toContain('llama3')
    expect(organizerFailureCopy('unavailable', model).title).toBe("Couldn't reach Ollama.")
  })
})
