import { describe, expect, it } from 'vitest'
import { isInternalPageUrl, NEW_TAB_TITLE, tabDisplayTitle } from './tab-title'

describe('tabDisplayTitle', () => {
  it('prefers the page title', () => {
    expect(tabDisplayTitle({ title: '  Example Domain ', url: 'https://example.com/' })).toBe(
      'Example Domain',
    )
  })

  it('falls back to the URL host', () => {
    expect(tabDisplayTitle({ title: '', url: 'https://example.com:8443/a?b' })).toBe(
      'example.com:8443',
    )
    expect(tabDisplayTitle({ title: ' ', url: 'dainamo://settings/' })).toBe('settings')
  })

  it('falls back to "New Tab" without a usable URL', () => {
    expect(tabDisplayTitle({ title: '', url: '' })).toBe(NEW_TAB_TITLE)
    expect(tabDisplayTitle({ title: '', url: 'about:blank' })).toBe(NEW_TAB_TITLE)
    expect(tabDisplayTitle({ title: '', url: 'not a url' })).toBe(NEW_TAB_TITLE)
  })
})

describe('isInternalPageUrl', () => {
  it('matches only the dainamo scheme', () => {
    expect(isInternalPageUrl('dainamo://newtab/')).toBe(true)
    expect(isInternalPageUrl('DAINAMO://newtab/')).toBe(true)
    expect(isInternalPageUrl('https://dainamo.dev/')).toBe(false)
    expect(isInternalPageUrl('')).toBe(false)
  })
})
