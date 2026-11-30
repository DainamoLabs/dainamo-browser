import { describe, expect, it } from 'vitest'
import { isOpenableUrl } from './openable-url'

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
