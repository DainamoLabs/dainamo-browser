import { describe, expect, it } from 'vitest'
import { isPrivateHost } from './private-host'

describe('isPrivateHost', () => {
  it.each([
    'http://localhost/',
    'http://app.localhost:3000/',
    'http://127.0.0.1/admin',
    'http://10.1.2.3/',
    'http://172.20.0.1/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1/',
    'http://0.0.0.0/',
    'http://[::1]/',
    'http://[fd00::1]/',
    'http://[fe80::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://printer.local/',
    'http://router/',
  ])('treats %s as private', (url) => {
    expect(isPrivateHost(url)).toBe(true)
  })

  it.each([
    'https://example.com/favicon.ico',
    'https://8.8.8.8/',
    'http://172.32.0.1/',
    'http://[2606:4700::1111]/',
    'not a url',
  ])('treats %s as public', (url) => {
    expect(isPrivateHost(url)).toBe(false)
  })
})
