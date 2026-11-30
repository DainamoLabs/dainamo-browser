import { describe, expect, it } from 'vitest'
import { isValidSearchTemplate, SEARCH_ENGINES, searchUrl } from './search-engines'

describe('search engines', () => {
  it('builds encoded search URLs for every preset', () => {
    for (const engine of Object.values(SEARCH_ENGINES)) {
      const url = new URL(searchUrl(engine.template, 'a&b c'))
      expect(url.protocol).toBe('https:')
      expect([...url.searchParams.values()]).toContain('a&b c')
    }
  })

  it.each([
    ['https://search.example/?q=%s', true],
    ['http://intranet:8080/find?term=%s&lang=en', true],
    ['https://search.example/%s', true],
    ['https://search.example/?q=', false],
    ['https://search.example/?q=%s&r=%s', false],
    ['javascript:alert(%s)', false],
    ['file:///%s', false],
    ['%s', false],
    [`https://x.example/?q=%s${'a'.repeat(3000)}`, false],
  ])('validates template %s → %s', (template, valid) => {
    expect(isValidSearchTemplate(template)).toBe(valid)
  })

  it('refuses invalid templates', () => {
    expect(() => searchUrl('javascript:%s', 'x')).toThrow()
  })
})
