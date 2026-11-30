import { describe, expect, it } from 'vitest'
import { SEARCH_ENGINES } from '../search-engines'
import { classifyInput } from './classify-input'

const template = SEARCH_ENGINES.duckduckgo.template
const classify = (text: string) => classifyInput(text, template)
const ddg = (query: string) => `https://duckduckgo.com/?q=${encodeURIComponent(query)}`

describe('classifyInput: URLs', () => {
  it.each([
    ['example.com', 'https://example.com/'],
    ['github.com/dainamo/browser', 'https://github.com/dainamo/browser'],
    ['Example.COM', 'https://example.com/'],
    ['sub.domain.co.uk/a?b=c#d', 'https://sub.domain.co.uk/a?b=c#d'],
    ['example.com:8443', 'https://example.com:8443/'],
    ['xn--bcher-kva.example', 'https://xn--bcher-kva.example/'],
    ['localhost', 'http://localhost/'],
    ['localhost:3000', 'http://localhost:3000/'],
    ['localhost:3000/api?x=1', 'http://localhost:3000/api?x=1'],
    ['app.localhost:5173', 'http://app.localhost:5173/'],
    ['127.0.0.1', 'http://127.0.0.1/'],
    ['192.168.1.1:8080/admin', 'http://192.168.1.1:8080/admin'],
    ['[::1]', 'http://[::1]/'],
    ['[::1]:8080/x', 'http://[::1]:8080/x'],
    ['[2001:db8::1]', 'http://[2001:db8::1]/'],
    ['foo.local', 'http://foo.local/'],
    ['printer.local:631', 'http://printer.local:631/'],
    ['intranet:8080', 'http://intranet:8080/'],
    ['http://example.com', 'http://example.com/'],
    ['https://example.com/a b', 'https://example.com/a%20b'],
    ['HTTPS://EXAMPLE.COM', 'https://example.com/'],
    ['dainamo://settings', 'dainamo://settings'],
    ['about:blank', 'about:blank'],
    ['mailto:someone@example.com', 'mailto:someone@example.com'],
    ['  example.com  ', 'https://example.com/'],
  ])('%s → %s', (input, url) => {
    expect(classify(input)).toEqual({ kind: 'url', url })
  })

  it('leaves dangerous explicit schemes for the caller to refuse', () => {
    expect(classify('javascript:alert(1)')).toMatchObject({ kind: 'url' })
    expect(classify('file:///etc/passwd')).toMatchObject({ kind: 'url' })
  })
})

describe('classifyInput: searches', () => {
  it.each([
    'what is 2+2',
    '2+2',
    'dainamo',
    'hello world.com',
    'user@example.com',
    'foo:bar',
    '1.5',
    '3.14159',
    '999.1.1.1',
    'example.c0m',
    '-bad-.com',
    'localhost:99999',
    'example.com:abc',
    '[::1',
    'C++',
    'how do I use example.com',
  ])('%s → search', (input) => {
    expect(classify(input)).toEqual({ kind: 'search', query: input, url: ddg(input) })
  })

  it('treats a leading ? as a forced search', () => {
    expect(classify('?example.com')).toEqual({
      kind: 'search',
      query: 'example.com',
      url: ddg('example.com'),
    })
    expect(classify('?   ')).toBeNull()
  })

  it('returns null for empty input', () => {
    expect(classify('')).toBeNull()
    expect(classify('   ')).toBeNull()
  })

  it('uses the given engine template', () => {
    expect(classifyInput('a b', SEARCH_ENGINES.google.template)).toMatchObject({
      url: 'https://www.google.com/search?q=a%20b',
    })
  })
})
