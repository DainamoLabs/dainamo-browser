import { describe, expect, it } from 'vitest'
import {
  MAX_ATTACHMENT_TITLE_LENGTH,
  MAX_PAGE_TEXT_LENGTH,
  MAX_SELECTION_TEXT_LENGTH,
} from '@shared/page-context'
import {
  attachmentTitle,
  isSamePage,
  pageAttachmentText,
  pageSupportOf,
  parsePageTextAnswer,
  samePageUrl,
  selectionAttachmentText,
} from './page-text'

describe('page text: what may be read (D-121)', () => {
  it.each([
    ['https://example.com/', false, null],
    ['http://127.0.0.1:8080/x', false, null],
    ['HTTPS://EXAMPLE.COM/', false, null],
    ['dainamo://settings/', false, 'internal'],
    ['dainamo://newtab/', true, 'internal'],
    ['https://example.com/', true, 'error'],
    ['file:///etc/passwd', false, 'unsupported'],
    ['about:blank', false, 'unsupported'],
    ['data:text/html,<p>x</p>', false, 'unsupported'],
    ['chrome://gpu', false, 'unsupported'],
    ['devtools://devtools/x', false, 'unsupported'],
    ['', false, 'unsupported'],
  ] as const)('%s (failed: %s) is %s', (url, failed, reason) => {
    expect(pageSupportOf({ url, failed })).toBe(reason)
  })
})

describe('page text: validating the answer', () => {
  it('accepts the two answer shapes only', () => {
    expect(parsePageTextAnswer({ kind: 'pdf' })).toEqual({ kind: 'pdf' })
    expect(
      parsePageTextAnswer({ kind: 'text', text: 'a', truncated: false, url: 'https://e/' }),
    ).toEqual({ kind: 'text', text: 'a', truncated: false, url: 'https://e/' })
    for (const bad of [
      null,
      undefined,
      'text',
      42,
      [],
      { kind: 'html' },
      { kind: 'text', text: 1, truncated: false, url: 'u' },
      { kind: 'text', text: 'a', truncated: 'no', url: 'u' },
      { kind: 'text', text: 'a', truncated: false },
      { kind: 'text', text: 'a', truncated: false, url: 'x'.repeat(3 * 1024 * 1024) },
    ]) {
      expect(parsePageTextAnswer(bad)).toBeNull()
    }
  })

  it('bounds an oversized answer, whatever the page claims', () => {
    const answer = parsePageTextAnswer({
      kind: 'text',
      text: 'y'.repeat(MAX_PAGE_TEXT_LENGTH * 3),
      truncated: false,
      url: 'https://e/',
    })
    expect(answer).toMatchObject({ kind: 'text', truncated: true })
    expect(answer?.kind === 'text' && answer.text.length).toBe(MAX_PAGE_TEXT_LENGTH + 1)
  })

  it('cleans and caps page and selection text, saying when it was cut', () => {
    expect(pageAttachmentText(' a\u202e b \n\n\n\nc ', false)).toEqual({
      text: 'a b\n\nc',
      truncated: false,
    })
    expect(pageAttachmentText('short', true)).toEqual({ text: 'short', truncated: true })
    const page = pageAttachmentText('z'.repeat(MAX_PAGE_TEXT_LENGTH + 1), false)
    expect(page.text).toHaveLength(MAX_PAGE_TEXT_LENGTH)
    expect(page.truncated).toBe(true)
    const selection = selectionAttachmentText('s'.repeat(MAX_SELECTION_TEXT_LENGTH + 5))
    expect(selection.text).toHaveLength(MAX_SELECTION_TEXT_LENGTH)
    expect(selection.truncated).toBe(true)
    // Mostly invisible characters: only a bounded prefix is scanned.
    const invisible = selectionAttachmentText('\u200b'.repeat(MAX_SELECTION_TEXT_LENGTH * 5))
    expect(invisible).toEqual({ text: '', truncated: true })
    expect(selectionAttachmentText('  \n ')).toEqual({ text: '', truncated: false })
  })

  it('titles an attachment with the page title as a label, else its address', () => {
    expect(attachmentTitle('  A\u202e\nstory ', 'https://e/')).toBe('A story')
    expect(attachmentTitle('', 'https://e/a#frag')).toBe('https://e/a')
    expect(attachmentTitle('t'.repeat(10_000), 'https://e/').length).toBeLessThanOrEqual(
      MAX_ATTACHMENT_TITLE_LENGTH,
    )
    // Bounded in UTF-16 units (the contract's), without splitting a surrogate pair.
    const astral = attachmentTitle('a' + '\u{1F600}'.repeat(400), 'https://e/')
    expect(astral).toHaveLength(MAX_ATTACHMENT_TITLE_LENGTH - 1)
    expect(astral.endsWith('\u{1F600}')).toBe(true)
    expect(attachmentTitle('\u{1F600}'.repeat(400), 'https://e/')).toHaveLength(
      MAX_ATTACHMENT_TITLE_LENGTH,
    )
  })
})

describe('page text: staleness (D-121)', () => {
  const source = { tabId: 1, contentsId: 10, document: 4, url: 'https://e.test/a#one' }

  it('is the same page only with the same contents, document and address', () => {
    expect(isSamePage(source, { contentsId: 10, document: 4, url: 'https://e.test/a' })).toBe(true)
    expect(isSamePage(source, { contentsId: 10, document: 4, url: 'https://e.test/a#two' })).toBe(
      true,
    )
    expect(isSamePage(source, undefined)).toBe(false)
    // Another document at the same address (a reload or a new navigation).
    expect(isSamePage(source, { contentsId: 10, document: 5, url: 'https://e.test/a' })).toBe(false)
    // The tab's contents were replaced (a crash, a discard).
    expect(isSamePage(source, { contentsId: 11, document: 4, url: 'https://e.test/a' })).toBe(false)
    // pushState to another address in the same document.
    expect(isSamePage(source, { contentsId: 10, document: 4, url: 'https://e.test/b' })).toBe(false)
    expect(samePageUrl('https://e/a?x=1', 'https://e/a?x=2')).toBe(false)
  })
})
