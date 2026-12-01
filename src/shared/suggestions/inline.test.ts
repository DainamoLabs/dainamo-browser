import { describe, expect, it } from 'vitest'
import {
  applicableCompletion,
  carriedCompletion,
  mayInlineComplete,
  type InputChange,
} from './inline'
import { createRequestSequence } from './request-sequence'

const change = (overrides: Partial<InputChange> = {}): InputChange => ({
  inputType: 'insertText',
  isComposing: false,
  selectionStart: 3,
  selectionEnd: 3,
  valueLength: 3,
  ...overrides,
})

describe('mayInlineComplete', () => {
  it('allows a typed character with the caret at the end', () => {
    expect(mayInlineComplete(change())).toBe(true)
  })

  it.each([
    ['deleting backwards', { inputType: 'deleteContentBackward' }],
    ['deleting forwards', { inputType: 'deleteContentForward' }],
    ['deleting a word', { inputType: 'deleteWordBackward' }],
    ['pasting', { inputType: 'insertFromPaste' }],
    ['dropping', { inputType: 'insertFromDrop' }],
    ['an IME composition', { inputType: 'insertCompositionText' }],
    ['typing while composing', { isComposing: true }],
    ['the caret in the middle', { selectionStart: 1, selectionEnd: 1 }],
    ['a selection', { selectionStart: 1, selectionEnd: 3 }],
    ['an unknown caret', { selectionStart: null, selectionEnd: null }],
  ])('refuses %s', (_name, overrides) => {
    expect(mayInlineComplete(change(overrides))).toBe(false)
  })
})

describe('carriedCompletion', () => {
  it('keeps the completion while the user types its next characters', () => {
    expect(carriedCompletion('gith', 'github.com/')).toBe('github.com/')
    expect(carriedCompletion('GitH', 'github.com/')).toBe('GitHub.com/')
  })

  it('drops it when the text diverges or reaches its end', () => {
    expect(carriedCompletion('gix', 'github.com/')).toBeNull()
    expect(carriedCompletion('github.com/', 'github.com/')).toBeNull()
    expect(carriedCompletion('', 'github.com/')).toBeNull()
    expect(carriedCompletion('git', null)).toBeNull()
  })
})

describe('applicableCompletion', () => {
  it('applies only a completion that extends exactly the typed text', () => {
    expect(applicableCompletion('git', 'github.com/')).toBe('github.com/')
    expect(applicableCompletion('Git', 'github.com/')).toBeNull()
    expect(applicableCompletion('gitx', 'github.com/')).toBeNull()
    expect(applicableCompletion('github.com/', 'github.com/')).toBeNull()
    expect(applicableCompletion('git', null)).toBeNull()
  })
})

describe('createRequestSequence', () => {
  it('accepts only the answer to the latest request', () => {
    const sequence = createRequestSequence()
    const first = sequence.next()
    const second = sequence.next()
    expect(sequence.isLatest(first)).toBe(false)
    expect(sequence.isLatest(second)).toBe(true)
  })

  it('drops pending answers when invalidated, until the next request', () => {
    const sequence = createRequestSequence()
    const id = sequence.next()
    sequence.invalidate()
    expect(sequence.isLatest(id)).toBe(false)
    const next = sequence.next()
    expect(next).toBeGreaterThan(id)
    expect(sequence.isLatest(next)).toBe(true)
    expect(sequence.isLatest(id)).toBe(false)
  })

  it('accepts nothing before the first request', () => {
    expect(createRequestSequence().isLatest(0)).toBe(false)
  })
})
