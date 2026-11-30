import { describe, expect, it } from 'vitest'
import { chromeUserAgent } from './user-agent'

describe('chromeUserAgent', () => {
  it('matches Chrome reduced user agents', () => {
    expect(chromeUserAgent('darwin', '144.0.7559.60')).toBe(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
    )
    expect(chromeUserAgent('win32', '144.1.2.3')).toContain('(Windows NT 10.0; Win64; x64)')
    expect(chromeUserAgent('linux', '144.1.2.3')).toContain('(X11; Linux x86_64)')
  })

  it('never mentions Electron or the app', () => {
    expect(chromeUserAgent('darwin', '144.0.0.0')).not.toMatch(/Electron|Dainamo/i)
  })
})
