import { describe, expect, it } from 'vitest'
import { INTERNAL_HOSTS, NEW_TAB_URL, internalUrl, parseInternalUrl } from './internal-url'

describe('internalUrl', () => {
  it('builds URLs on the dainamo scheme', () => {
    expect(NEW_TAB_URL).toBe('dainamo://newtab/')
    expect(internalUrl('settings', 'search')).toBe('dainamo://settings/search')
    expect(internalUrl('history', '/today')).toBe('dainamo://history/today')
  })

  it('round-trips every known host', () => {
    for (const host of INTERNAL_HOSTS) {
      expect(parseInternalUrl(internalUrl(host))).toBe(host)
    }
  })
})

describe('parseInternalUrl', () => {
  it.each([
    ['dainamo://newtab/', 'newtab'],
    ['dainamo://SETTINGS/x?y#z', 'settings'],
  ])('accepts %s', (url, host) => {
    expect(parseInternalUrl(url)).toBe(host)
  })

  it.each([
    'https://newtab/',
    'dainamo://unknown/',
    'dainamo://newtab:80/',
    'dainamo://user@newtab/',
    'dainamo:newtab',
    'not a url',
    '',
    'javascript:alert(1)',
  ])('rejects %s', (url) => {
    expect(parseInternalUrl(url)).toBeNull()
  })
})
