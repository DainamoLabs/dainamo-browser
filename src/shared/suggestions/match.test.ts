import { describe, expect, it } from 'vitest'
import {
  classifyMatch,
  hostEndOf,
  matchRanges,
  MAX_MATCH_RANGES,
  MAX_QUERY_TERMS,
  MAX_SUGGESTION_QUERY_LENGTH,
  parseSuggestionQuery,
  urlMatchKey,
  type SuggestionQuery,
} from './match'

const query = (text: string): SuggestionQuery => {
  const parsed = parseSuggestionQuery(text)
  if (parsed === null) throw new Error(`no query for ${text}`)
  return parsed
}

describe('urlMatchKey', () => {
  it.each([
    ['https://github.com/anthropics', 'github.com/anthropics'],
    ['http://www.Example.com/A?q=1', 'example.com/a?q=1'],
    ['https://www.www.example/', 'www.example/'],
    ['http://127.0.0.1:8080/a', '127.0.0.1:8080/a'],
    ['https://wwwx.example/', 'wwwx.example/'],
    ['ftp://www.example/', 'ftp://www.example/'],
  ])('%s → %s', (url, key) => {
    expect(urlMatchKey(url)).toBe(key)
  })

  it('finds where the host ends', () => {
    expect(hostEndOf('github.com/x')).toBe(10)
    expect(hostEndOf('a.example?q')).toBe(9)
    expect(hostEndOf('a.example#f')).toBe(9)
    expect(hostEndOf('127.0.0.1:80')).toBe(12)
  })
})

describe('parseSuggestionQuery', () => {
  it('strips the scheme and www. from one-word input', () => {
    expect(query('HTTPS://www.GitHub.com/x')).toMatchObject({
      terms: ['github.com/x'],
      prefixes: ['github.com/x'],
      scheme: 'https',
      typedHost: 'www.github.com/x',
    })
    expect(query('git')).toMatchObject({ prefixes: ['git'], scheme: null, typedHost: 'git' })
  })

  it('splits input with spaces into words and does no prefix matching', () => {
    expect(query('  Page  a page ')).toMatchObject({ terms: ['page', 'a'], prefixes: [] })
  })

  it('bounds the number of words and the length', () => {
    const words = Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ')
    expect(query(words).terms).toHaveLength(MAX_QUERY_TERMS)
    expect(parseSuggestionQuery('a'.repeat(MAX_SUGGESTION_QUERY_LENGTH + 1))).toBeNull()
    expect(parseSuggestionQuery('a'.repeat(MAX_SUGGESTION_QUERY_LENGTH))).not.toBeNull()
  })

  it('is null for blank input and matches nothing for a bare scheme', () => {
    expect(parseSuggestionQuery('   ')).toBeNull()
    expect(query('https://')).toMatchObject({ terms: [], prefixes: [] })
    expect(classifyMatch(query('https://'), 'https://a.example/', 'A')).toBeNull()
  })

  it('adds the punycode form of a non-ASCII host', () => {
    expect(query('bücher.example').prefixes).toEqual(['bücher.example', 'xn--bcher-kva.example'])
    expect(query('Bücher.example/Path').prefixes).toEqual([
      'bücher.example/path',
      'xn--bcher-kva.example/path',
    ])
    // Not a valid host: no ASCII form.
    expect(query('bü%ch').prefixes).toEqual(['bü%ch'])
  })
})

describe('classifyMatch', () => {
  it('ranks host starts above URL starts above words above substrings', () => {
    expect(classifyMatch(query('git'), 'https://github.com/x', '')).toBe('host-prefix')
    expect(classifyMatch(query('github.com'), 'https://github.com/x', '')).toBe('host-prefix')
    expect(classifyMatch(query('github.com/x'), 'https://github.com/x', '')).toBe('url-prefix')
    expect(classifyMatch(query('hub'), 'https://github.com/x', 'Hub of code')).toBe('word')
    expect(classifyMatch(query('ithu'), 'https://github.com/x', '')).toBe('substring')
    expect(classifyMatch(query('nothing'), 'https://github.com/x', 'Title')).toBeNull()
  })

  it('ignores scheme and www. on both sides', () => {
    expect(classifyMatch(query('www.exa'), 'http://example.com/', '')).toBe('host-prefix')
    expect(classifyMatch(query('exa'), 'https://www.example.com/', '')).toBe('host-prefix')
    expect(classifyMatch(query('http://exa'), 'http://www.example.com/', '')).toBe('host-prefix')
  })

  it('requires the scheme the user typed', () => {
    expect(classifyMatch(query('https://exa'), 'http://example.com/', '')).toBeNull()
    expect(classifyMatch(query('http://exa'), 'https://example.com/', '')).toBeNull()
  })

  it('matches every word of a multi-word query in the URL or title', () => {
    expect(classifyMatch(query('rust book'), 'https://doc.rust-lang.org/book/', '')).toBe('word')
    expect(classifyMatch(query('rust guide'), 'https://doc.rust-lang.org/', 'The guide')).toBe(
      'word',
    )
    expect(classifyMatch(query('ust book'), 'https://doc.rust-lang.org/book/', '')).toBe(
      'substring',
    )
    expect(classifyMatch(query('rust missing'), 'https://doc.rust-lang.org/', 'Guide')).toBeNull()
  })

  it('matches IDN hosts typed in Unicode through their punycode form', () => {
    expect(classifyMatch(query('bücher.example'), 'https://xn--bcher-kva.example/', '')).toBe(
      'host-prefix',
    )
    // A partly typed label has no punycode prefix; the title can still match.
    expect(classifyMatch(query('büch'), 'https://xn--bcher-kva.example/', 'Bücher')).toBe('word')
  })

  it('treats URL punctuation as word breaks', () => {
    expect(classifyMatch(query('issues'), 'https://github.com/a/b/issues?q=1', '')).toBe('word')
    expect(classifyMatch(query('q'), 'https://github.com/a?q=1', 'x')).toBe('word')
  })
})

describe('matchRanges', () => {
  it('finds every case-insensitive occurrence and merges overlaps', () => {
    expect(matchRanges('Page A page', ['page'])).toEqual([
      [0, 4],
      [7, 11],
    ])
    expect(matchRanges('abcdef', ['abc', 'bcd'])).toEqual([[0, 4]])
    expect(matchRanges('abc', ['x', ''])).toEqual([])
  })

  it('is bounded', () => {
    expect(matchRanges('a '.repeat(100), ['a'])).toHaveLength(MAX_MATCH_RANGES)
  })

  it('skips emphasis when lowercasing changes the length', () => {
    expect(matchRanges('İstanbul', ['stan'])).toEqual([])
  })
})
