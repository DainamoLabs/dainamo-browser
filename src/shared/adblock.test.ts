import { describe, expect, it } from 'vitest'
import { adblockSiteOf, isAdblockSite, MAX_ADBLOCK_SITE_LENGTH } from './adblock'

describe('adblockSiteOf (D-097)', () => {
  it.each([
    ['https://www.Example.com/a?b#c', 'www.example.com'],
    ['http://example.com:8080/', 'example.com'],
    ['wss://example.com/socket', 'example.com'],
    ['https://example.com./', 'example.com'],
    ['https://[::1]:3000/', '[::1]'],
    ['http://127.0.0.1/', '127.0.0.1'],
  ])('%s is %s', (url, site) => {
    expect(adblockSiteOf(url)).toBe(site)
  })

  it.each([
    'dainamo://settings/',
    'file:///etc/hosts',
    'about:blank',
    'data:text/html,x',
    'not a url',
    `https://${'a'.repeat(9000)}.com/`,
  ])('%s has no site', (url) => {
    expect(adblockSiteOf(url)).toBeNull()
  })
})

describe('isAdblockSite', () => {
  it.each(['example.com', 'www.example.com', '127.0.0.1', '[::1]', 'localhost'])(
    'accepts %s',
    (site) => {
      expect(isAdblockSite(site)).toBe(true)
    },
  )

  it.each([
    '',
    'Example.com',
    'example.com.',
    'example.com:80',
    'https://example.com',
    'example.com/path',
    'user@example.com',
    'exa mple.com',
    'a'.repeat(MAX_ADBLOCK_SITE_LENGTH + 1),
  ])('refuses %j', (site) => {
    expect(isAdblockSite(site)).toBe(false)
  })
})
