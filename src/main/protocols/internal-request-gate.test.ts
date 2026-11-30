import { describe, expect, it } from 'vitest'
import { isInternalRequestAllowed } from './internal-request-gate'

describe('isInternalRequestAllowed', () => {
  it('lets internal pages load their own subresources', () => {
    for (const resourceType of ['script', 'stylesheet', 'image', 'font', 'xhr', 'other']) {
      expect(
        isInternalRequestAllowed({ resourceType, frameUrl: 'dainamo://newtab/' }),
        resourceType,
      ).toBe(true)
    }
  })

  it('refuses subresources requested by web content or unknown frames', () => {
    for (const frameUrl of ['https://example.com/', 'http://localhost:5173/', 'about:blank', '']) {
      expect(isInternalRequestAllowed({ resourceType: 'image', frameUrl }), frameUrl).toBe(false)
    }
    expect(isInternalRequestAllowed({ resourceType: 'script', frameUrl: undefined })).toBe(false)
  })

  it('never allows internal pages to be framed, even by internal pages', () => {
    expect(
      isInternalRequestAllowed({ resourceType: 'subFrame', frameUrl: 'dainamo://newtab/' }),
    ).toBe(false)
    expect(
      isInternalRequestAllowed({ resourceType: 'subFrame', frameUrl: 'https://a.example/' }),
    ).toBe(false)
  })

  it('leaves top-level navigations to the navigation policy', () => {
    expect(isInternalRequestAllowed({ resourceType: 'mainFrame', frameUrl: undefined })).toBe(true)
  })
})
