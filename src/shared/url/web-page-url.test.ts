import { describe, expect, it } from 'vitest'
import { bookmarkUrlOf, committedTitle, fileNameTitle, historyUrlOf } from './web-page-url'

describe('historyUrlOf', () => {
  it('keeps http(s) URLs without credentials or fragment', () => {
    expect(historyUrlOf('https://user:pw@a.example/x?q=1#frag')).toBe('https://a.example/x?q=1')
    expect(historyUrlOf('http://user@127.0.0.1:8080/')).toBe('http://127.0.0.1:8080/')
    expect(historyUrlOf('HTTPS://A.EXAMPLE')).toBe('https://a.example/')
  })

  it.each([
    'dainamo://history/',
    'about:blank',
    'data:text/html,x',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'chrome://gpu',
    'nonsense',
    '',
  ])('does not record %s', (url) => {
    expect(historyUrlOf(url)).toBeNull()
  })
})

describe('bookmarkUrlOf', () => {
  it('drops credentials but keeps the fragment', () => {
    expect(bookmarkUrlOf('https://user:pw@a.example/doc#section')).toBe(
      'https://a.example/doc#section',
    )
  })

  it.each(['dainamo://bookmarks/', 'about:blank', 'mailto:a@b.example', 'ftp://a.example/'])(
    'refuses %s',
    (url) => {
      expect(bookmarkUrlOf(url)).toBeNull()
    },
  )
})

describe('committedTitle', () => {
  it('drops the formatted URL Chromium shows before a page sets a title', () => {
    expect(committedTitle('127.0.0.1:57501/one', 'http://127.0.0.1:57501/one')).toBe('')
    expect(committedTitle('example.com', 'http://example.com/')).toBe('')
    expect(committedTitle('https://example.com/a', 'https://example.com/a')).toBe('')
    expect(committedTitle('example.com/a b', 'http://example.com/a%20b')).toBe('')
    expect(committedTitle('example.com/x', 'http://user:pw@example.com/x')).toBe('')
    expect(committedTitle('  ', 'http://example.com/')).toBe('')
  })

  it('keeps real titles', () => {
    expect(committedTitle('First page', 'http://127.0.0.1:57501/one')).toBe('First page')
    expect(committedTitle('one', 'http://127.0.0.1:57501/one')).toBe('one')
  })
})

describe('fileNameTitle', () => {
  it('is the decoded last path segment, else the host', () => {
    expect(fileNameTitle('https://example.com/docs/Annual%20Report.pdf?x=1#page=2')).toBe(
      'Annual Report.pdf',
    )
    expect(fileNameTitle('https://example.com/docs/report.pdf/')).toBe('report.pdf')
    expect(fileNameTitle('https://user:pw@example.com/')).toBe('example.com')
    expect(fileNameTitle('http://127.0.0.1:8080/%E0%A4%A')).toBe('%E0%A4%A')
  })

  it('is empty for anything but web pages', () => {
    expect(fileNameTitle('dainamo://settings/')).toBe('')
    expect(fileNameTitle('file:///tmp/a.pdf')).toBe('')
    expect(fileNameTitle('not a url')).toBe('')
  })
})
