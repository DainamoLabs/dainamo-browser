import { describe, expect, it } from 'vitest'
import { isNewTabTarget, isOpenableUrl } from './openable-url'

describe('isOpenableUrl', () => {
  it.each([
    'https://example.com/',
    'http://localhost:3000/a?b#c',
    'about:blank',
    'dainamo://newtab/',
    'dainamo://settings/search',
  ])('accepts %s', (url) => {
    expect(isOpenableUrl(url)).toBe(true)
  })

  it.each([
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<h1>x</h1>',
    'dainamo://ui/',
    'dainamo://unknown/',
    'about:config',
    'chrome://settings',
    'blob:https://example.com/x',
    'https://',
    'example.com',
    '',
  ])('rejects %s', (url) => {
    expect(isOpenableUrl(url)).toBe(false)
  })
})

describe('isNewTabTarget', () => {
  it('allows web pages and about:blank only (window.open, Open Link in New Tab)', () => {
    expect(isNewTabTarget('https://a.example/')).toBe(true)
    expect(isNewTabTarget('HTTP://a.example/')).toBe(true)
    expect(isNewTabTarget('about:blank')).toBe(true)
    for (const url of [
      'dainamo://history/',
      'about:srcdoc',
      'file:///etc/passwd',
      'https://',
      '',
    ]) {
      expect(isNewTabTarget(url), url).toBe(false)
    }
  })
})
