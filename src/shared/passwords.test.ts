import { describe, expect, it } from 'vitest'
import { isInsecureLoginOrigin, isLoginOrigin, loginHostOf, loginOriginOf } from './passwords'

describe('login origins (D-106)', () => {
  it('is the exact scheme, host and port of an http(s) URL', () => {
    expect(loginOriginOf('https://accounts.example.com/signin?next=/x#y')).toBe(
      'https://accounts.example.com',
    )
    expect(loginOriginOf('HTTPS://Example.COM:443/')).toBe('https://example.com')
    expect(loginOriginOf('http://example.com:80/a')).toBe('http://example.com')
    expect(loginOriginOf('https://example.com:8443/a')).toBe('https://example.com:8443')
    expect(loginOriginOf('http://127.0.0.1:5173/login')).toBe('http://127.0.0.1:5173')
    expect(loginOriginOf('http://[::1]:8080/')).toBe('http://[::1]:8080')
  })

  it('puts IDN hosts in punycode, so a lookalike is another origin', () => {
    expect(loginOriginOf('https://bücher.example/')).toBe('https://xn--bcher-kva.example')
    // Cyrillic "а" in "pаypal" is not Latin "a".
    expect(loginOriginOf('https://pаypal.com/')).not.toBe(loginOriginOf('https://paypal.com/'))
  })

  it('tells schemes, ports and subdomains apart', () => {
    const origin = loginOriginOf('https://example.com/')
    for (const other of [
      'http://example.com/',
      'https://example.com:444/',
      'https://www.example.com/',
      'https://login.example.com/',
      'https://example.com.evil.example/',
    ]) {
      expect(loginOriginOf(other)).not.toBe(origin)
    }
  })

  it('refuses other schemes, credentials and garbage', () => {
    for (const url of [
      'ftp://example.com/',
      'file:///etc/passwd',
      'dainamo://settings/',
      'javascript:alert(1)',
      'data:text/html,x',
      'about:blank',
      'https://user:pw@example.com/',
      'https://user@example.com/',
      'not a url',
      '',
      `https://${'a'.repeat(300)}.example/`,
    ]) {
      expect(loginOriginOf(url), url).toBeNull()
    }
  })

  it('accepts exactly an origin', () => {
    expect(isLoginOrigin('https://example.com')).toBe(true)
    expect(isLoginOrigin('https://example.com/')).toBe(false)
    expect(isLoginOrigin('https://EXAMPLE.com')).toBe(false)
    expect(isLoginOrigin('https://example.com:443')).toBe(false)
    expect(isLoginOrigin('http://localhost:3000')).toBe(true)
  })

  it('marks plain http other than loopback insecure', () => {
    expect(isInsecureLoginOrigin('http://example.com')).toBe(true)
    expect(isInsecureLoginOrigin('https://example.com')).toBe(false)
    expect(isInsecureLoginOrigin('http://127.0.0.1:8080')).toBe(false)
    expect(isInsecureLoginOrigin('http://localhost:8080')).toBe(false)
  })

  it('shows the host without the scheme', () => {
    expect(loginHostOf('https://a.example:8443')).toBe('a.example:8443')
  })
})
