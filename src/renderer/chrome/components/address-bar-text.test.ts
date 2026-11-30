import { describe, expect, it } from 'vitest'
import {
  ADDRESS_ERROR_MESSAGE,
  addressHint,
  displayUrl,
  hostOf,
  isBlankPageUrl,
} from './address-bar-text'

const engine = { name: 'DuckDuckGo', template: 'https://duckduckgo.com/?q=%s' }

describe('isBlankPageUrl', () => {
  it('matches empty and the new-tab page, not about:blank', () => {
    expect(isBlankPageUrl('')).toBe(true)
    expect(isBlankPageUrl('about:blank')).toBe(false)
    expect(isBlankPageUrl('dainamo://newtab/')).toBe(true)
    expect(isBlankPageUrl('dainamo://settings/')).toBe(false)
    expect(isBlankPageUrl('https://example.com/')).toBe(false)
  })
})

describe('displayUrl', () => {
  it('is empty for blank pages', () => {
    expect(displayUrl('dainamo://newtab/')).toEqual({ text: '', host: null })
    expect(displayUrl('')).toEqual({ text: '', host: null })
  })

  it('shows about:blank literally, so page-written popups never look like a new tab', () => {
    expect(displayUrl('about:blank')).toEqual({ text: 'about:blank', host: null })
  })

  it('drops the scheme and a lone trailing slash of web URLs', () => {
    expect(displayUrl('https://example.com/')).toEqual({
      text: 'example.com',
      host: { start: 0, end: 11 },
    })
    expect(displayUrl('http://localhost:3000/').text).toBe('localhost:3000')
  })

  it('keeps paths, queries and hashes', () => {
    expect(displayUrl('https://example.com/a/b/').text).toBe('example.com/a/b/')
    expect(displayUrl('https://example.com/?q=1').text).toBe('example.com/?q=1')
    expect(displayUrl('https://example.com/#top').text).toBe('example.com/#top')
  })

  it('never shows credentials', () => {
    expect(displayUrl('https://bank.com@evil.example/login').text).toBe('evil.example/login')
    expect(displayUrl('https://user:pass@example.com/').text).toBe('example.com')
  })

  it('shows internal pages with their scheme and emphasises the host', () => {
    expect(displayUrl('dainamo://settings/')).toEqual({
      text: 'dainamo://settings',
      host: { start: 10, end: 18 },
    })
    expect(displayUrl('dainamo://history/?q=x').text).toBe('dainamo://history/?q=x')
  })

  it('shows other URLs verbatim', () => {
    expect(displayUrl('data:text/plain,hi')).toEqual({ text: 'data:text/plain,hi', host: null })
    expect(displayUrl('not a url')).toEqual({ text: 'not a url', host: null })
  })
})

describe('hostOf', () => {
  it('returns the host with port, or empty', () => {
    expect(hostOf('https://example.com:8443/a')).toBe('example.com:8443')
    expect(hostOf('nope')).toBe('')
    expect(hostOf('about:blank')).toBe('')
  })
})

describe('addressHint', () => {
  it('needs an engine and some text', () => {
    expect(addressHint('example.com', null)).toBeNull()
    expect(addressHint('   ', engine)).toBeNull()
  })

  it('describes searches', () => {
    expect(addressHint('what is dainamo', engine)).toBe('Search DuckDuckGo')
  })

  it('describes navigations by host', () => {
    expect(addressHint('example.com/path', engine)).toBe('Go to example.com')
    expect(addressHint('http://localhost:5173', engine)).toBe('Go to localhost:5173')
    expect(addressHint('dainamo://settings', engine)).toBe('Go to dainamo://settings')
    expect(addressHint('about:blank', engine)).toBe('Go to about:blank')
  })

  it('flags external apps and unopenable addresses', () => {
    expect(addressHint('mailto:someone@example.com', engine)).toBe(
      'Open mailto: link in another app',
    )
    expect(addressHint('tel:+15551234', engine)).toBe('Open tel: link in another app')
    expect(addressHint('file:///etc/passwd', engine)).toBe(ADDRESS_ERROR_MESSAGE)
    expect(addressHint('javascript:alert(1)', engine)).toBe(ADDRESS_ERROR_MESSAGE)
    expect(addressHint('dainamo://nope', engine)).toBe(ADDRESS_ERROR_MESSAGE)
  })
})
