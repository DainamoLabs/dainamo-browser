import { describe, expect, it } from 'vitest'
import { originParts } from './origin-parts'

describe('originParts', () => {
  it('splits scheme, host and port', () => {
    expect(originParts('https://maps.example')).toEqual({
      scheme: 'https://',
      host: 'maps.example',
      port: '',
    })
    expect(originParts('http://127.0.0.1:8080')).toEqual({
      scheme: 'http://',
      host: '127.0.0.1',
      port: ':8080',
    })
    expect(originParts('http://[::1]:3000/')).toEqual({
      scheme: 'http://',
      host: '[::1]',
      port: ':3000',
    })
  })

  it('keeps a long deceptive host whole, so the display can cut it from the left', () => {
    const host = `accounts.google.com.${'a'.repeat(200)}.evil.example`
    expect(originParts(`https://${host}`).host).toBe(host)
  })

  it('treats anything that is not an origin as host text', () => {
    expect(originParts('This page')).toEqual({ scheme: '', host: 'This page', port: '' })
    expect(originParts('https://a.example/path')).toEqual({
      scheme: '',
      host: 'https://a.example/path',
      port: '',
    })
  })
})
