import { describe, expect, it } from 'vitest'
import { originOf } from './url-origin'

describe('originOf', () => {
  it('serializes web and custom-scheme origins', () => {
    expect(originOf('http://localhost:5173/chrome/index.html')).toBe('http://localhost:5173')
    expect(originOf('https://Example.com/a?b')).toBe('https://example.com')
    expect(originOf('dainamo://ui/')).toBe('dainamo://ui')
    expect(originOf('dainamo://NewTab/x')).toBe('dainamo://newtab')
  })

  it('returns null for URLs without a host or unparseable input', () => {
    expect(originOf('about:blank')).toBeNull()
    expect(originOf('data:text/html,x')).toBeNull()
    expect(originOf('nope')).toBeNull()
  })
})
