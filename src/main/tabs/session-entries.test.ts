import { describe, expect, it } from 'vitest'
import {
  MAX_SESSION_ENTRIES,
  sanitizeSessionTab,
  sessionUrlOf,
  type SessionEntry,
  withoutRemovedEntries,
} from './session-entries'

const entry = (url: string, title = ''): SessionEntry => ({ url, title })

describe('sessionUrlOf', () => {
  it.each([
    ['https://example.com/a?q=1#top', 'https://example.com/a?q=1#top'],
    ['http://127.0.0.1:8080/', 'http://127.0.0.1:8080/'],
    ['about:blank', 'about:blank'],
    ['dainamo://settings/privacy', 'dainamo://settings/privacy'],
    ['https://user:secret@example.com/x', 'https://example.com/x'],
    ['https://user@example.com/', 'https://example.com/'],
  ])('keeps %s as %s', (url, expected) => {
    expect(sessionUrlOf(url)).toBe(expected)
  })

  it.each([
    'data:text/html,<p>hi',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'blob:https://example.com/uuid',
    'chrome-error://chromewebdata/',
    'dainamo://ui/',
    'about:srcdoc',
    '',
    'not a url',
    `https://example.com/${'a'.repeat(8200)}`,
  ])('drops %s', (url) => {
    expect(sessionUrlOf(url)).toBeNull()
  })
})

describe('sanitizeSessionTab', () => {
  it('keeps a clean list as it is', () => {
    const entries = [entry('https://a.example/', 'A'), entry('https://b.example/', 'B')]
    expect(sanitizeSessionTab(entries, 1)).toEqual({ entries, index: 1 })
  })

  it('drops unsafe entries and keeps the index on the same page', () => {
    expect(
      sanitizeSessionTab(
        [
          entry('data:text/html,x'),
          entry('https://a.example/'),
          entry('file:///x'),
          entry('https://user:pw@b.example/', 'B'),
          entry('https://c.example/'),
        ],
        3,
      ),
    ).toEqual({
      entries: [
        entry('https://a.example/'),
        entry('https://b.example/', 'B'),
        entry('https://c.example/'),
      ],
      index: 1,
    })
  })

  it('moves the index to the nearest earlier entry when the current one is dropped', () => {
    expect(
      sanitizeSessionTab(
        [entry('https://a.example/'), entry('data:,x'), entry('https://c.example/')],
        1,
      ),
    ).toEqual({ entries: [entry('https://a.example/'), entry('https://c.example/')], index: 0 })
  })

  it('uses the first later entry when nothing before the current one is kept', () => {
    expect(
      sanitizeSessionTab([entry('data:,x'), entry('file:///y'), entry('https://c.example/')], 0),
    ).toEqual({ entries: [entry('https://c.example/')], index: 0 })
  })

  it('returns null when nothing can be kept', () => {
    expect(sanitizeSessionTab([entry('data:,x')], 0)).toBeNull()
    expect(sanitizeSessionTab([], 0)).toBeNull()
  })

  it('bounds titles', () => {
    const tab = sanitizeSessionTab([entry('https://a.example/', 'x'.repeat(5000))], 0)
    expect(tab?.entries[0]?.title).toHaveLength(1024)
  })

  it(`keeps at most ${MAX_SESSION_ENTRIES} entries around the current one`, () => {
    const entries = Array.from({ length: 120 }, (_, i) => entry(`https://e.example/${i}`))
    const atEnd = sanitizeSessionTab(entries, 119)
    expect(atEnd?.entries).toHaveLength(MAX_SESSION_ENTRIES)
    expect(atEnd?.entries.at(-1)?.url).toBe('https://e.example/119')
    expect(atEnd?.index).toBe(MAX_SESSION_ENTRIES - 1)

    const inMiddle = sanitizeSessionTab(entries, 60)
    expect(inMiddle?.entries).toHaveLength(MAX_SESSION_ENTRIES)
    expect(inMiddle?.entries[inMiddle.index]?.url).toBe('https://e.example/60')

    const atStart = sanitizeSessionTab(entries, 0)
    expect(atStart).toMatchObject({ index: 0 })
    expect(atStart?.entries[0]?.url).toBe('https://e.example/0')
  })
})

describe('withoutRemovedEntries', () => {
  const tab = {
    entries: [
      { url: 'dainamo://newtab/', title: 'New Tab' },
      { url: 'https://a.example/#x', title: 'A' },
      { url: 'https://b.example/', title: 'B' },
      { url: 'https://a.example/', title: 'A again' },
    ],
    index: 2,
  }

  it('keeps only the current entry when all history is deleted', () => {
    expect(withoutRemovedEntries(tab, { all: true })).toEqual({
      entries: [{ url: 'https://b.example/', title: 'B' }],
      index: 0,
    })
  })

  it('drops entries of deleted pages (ignoring fragments) and keeps the current one', () => {
    const removed = { all: false, urls: new Set(['https://a.example/', 'https://b.example/']) }
    expect(withoutRemovedEntries(tab, removed)).toEqual({
      entries: [
        { url: 'dainamo://newtab/', title: 'New Tab' },
        { url: 'https://b.example/', title: 'B' },
      ],
      index: 1,
    })
    expect(withoutRemovedEntries(tab, removed, false)).toBeNull()
  })
})
