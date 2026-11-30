import { describe, expect, it } from 'vitest'
import { initialOf, TINT_CLASSES, tintIndexOf } from './page-initial'

describe('initialOf', () => {
  it('takes the first letter of the host without www.', () => {
    expect(initialOf('https://www.youtube.com/')).toBe('Y')
    expect(initialOf('https://github.com/x')).toBe('G')
    // Hosts are ASCII (punycode) once parsed.
    expect(initialOf('https://élan.example/')).toBe('X')
  })

  it('has no letter for IP addresses, digits and unparsable URLs', () => {
    expect(initialOf('http://127.0.0.1:8080/')).toBeNull()
    expect(initialOf('http://[::1]/')).toBeNull()
    expect(initialOf('https://9gag.com/')).toBeNull()
    expect(initialOf('not a url')).toBeNull()
  })
})

describe('tintIndexOf', () => {
  it('is stable per host and ignores www., paths and schemes', () => {
    const index = tintIndexOf('https://github.com/')
    expect(tintIndexOf('http://www.github.com/dainamo?x=1')).toBe(index)
    expect(index).toBeGreaterThanOrEqual(0)
    expect(index).toBeLessThan(TINT_CLASSES.length)
  })

  it('spreads hosts over the tints', () => {
    const hosts = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l']
    const used = new Set(hosts.map((host) => tintIndexOf(`https://${host}.example/`)))
    expect(used.size).toBeGreaterThan(3)
  })
})
