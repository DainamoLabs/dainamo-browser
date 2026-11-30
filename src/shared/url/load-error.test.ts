import { describe, expect, it } from 'vitest'
import { describeLoadError, isCertificateError } from './load-error'

describe('describeLoadError', () => {
  it.each([
    [-202, 'certificate'],
    [-201, 'certificate'],
    [-107, 'tls'],
    [-113, 'tls'],
    [-110, 'tls'],
    [-105, 'not-found'],
    [-106, 'offline'],
    [-102, 'unreachable'],
    [-118, 'unreachable'],
    [-20, 'blocked'],
    [-312, 'blocked'],
    [-310, 'other'],
    [-999, 'other'],
  ])('maps %i to %s', (code, kind) => {
    expect(describeLoadError(code, 'example.com').kind).toBe(kind)
  })

  it('names the host', () => {
    expect(describeLoadError(-105, 'exmaple.com').detail).toContain('exmaple.com')
    expect(describeLoadError(-105, '').detail).toContain('This site')
  })

  it('recognises the certificate error range', () => {
    expect(isCertificateError(-200)).toBe(true)
    expect(isCertificateError(-299)).toBe(true)
    expect(isCertificateError(-300)).toBe(false)
    expect(isCertificateError(-199)).toBe(false)
  })
})
