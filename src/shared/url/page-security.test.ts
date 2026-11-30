import { describe, expect, it } from 'vitest'
import { pageSecurityOf } from './page-security'

describe('pageSecurityOf', () => {
  it.each([
    ['https://example.com/', 'secure'],
    ['http://example.com/', 'insecure'],
    ['dainamo://settings/', 'internal'],
    ['about:blank', 'none'],
    ['', 'none'],
  ])('%s → %s', (url, security) => {
    expect(pageSecurityOf(url)).toBe(security)
  })
})
