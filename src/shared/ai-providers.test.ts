import { describe, expect, it } from 'vitest'
import {
  apiKeyHintOf,
  checkEndpoint,
  cleanProviderName,
  endpointNetworkOf,
  isApiKeyShaped,
  isModelId,
  PROVIDER_KINDS,
  PROVIDER_PRESETS,
} from './ai-providers'

const confirmed = { allowPrivateHttp: true }
const unconfirmed = { allowPrivateHttp: false }

describe('checkEndpoint (D-112)', () => {
  it.each([
    'https://api.example.com/v1',
    'https://203.0.113.5/v1',
    'https://192.168.1.10:8443',
    'http://127.0.0.1:11434',
    'http://localhost:1234/v1',
    'http://[::1]:8080',
    'http://127.12.0.1:9931/v1',
  ])('accepts %s', (url) => {
    expect(checkEndpoint(url, unconfirmed).ok).toBe(true)
  })

  it.each([
    ['http://api.example.com/v1', 'insecure'],
    ['http://203.0.113.5:11434', 'insecure'],
    ['http://8.8.8.8', 'insecure'],
    ['http://[2001:db8::1]/v1', 'insecure'],
    ['ftp://127.0.0.1', 'unsupported'],
    ['file:///tmp/model', 'unsupported'],
    ['javascript:alert(1)', 'unsupported'],
    ['https://user:pass@api.example.com', 'unsupported'],
    ['https://api.example.com/v1?key=1', 'unsupported'],
    ['https://api.example.com/v1#x', 'unsupported'],
    ['https://api.example.com/v1?', 'unsupported'],
    ['not a url', 'invalid'],
    ['', 'invalid'],
    [`https://a.example/${'x'.repeat(600)}`, 'invalid'],
  ] as const)('refuses %s as %s', (url, reason) => {
    expect(checkEndpoint(url, confirmed)).toEqual({ ok: false, reason })
  })

  it.each([
    'http://192.168.1.20:11434',
    'http://10.0.0.5:1234/v1',
    'http://172.16.4.4',
    'http://my-server.local:11434',
    'http://[fd00::5]:8080',
  ])('allows plain http to the local network %s only once confirmed', (url) => {
    expect(checkEndpoint(url, unconfirmed)).toEqual({ ok: false, reason: 'needs-confirmation' })
    expect(checkEndpoint(url, confirmed)).toMatchObject({ ok: true, network: 'local-network' })
  })

  it('normalises: no trailing slash, lower-case host, default port dropped', () => {
    expect(checkEndpoint(' HTTPS://API.Example.COM:443/v1/ ', unconfirmed)).toEqual({
      ok: true,
      url: 'https://api.example.com/v1',
      network: 'internet',
    })
    expect(checkEndpoint('http://127.0.0.1:11434/', unconfirmed)).toMatchObject({
      url: 'http://127.0.0.1:11434',
      network: 'this-device',
    })
  })

  it('judges names without resolving them', () => {
    expect(endpointNetworkOf('http://localhost:1')).toBe('this-device')
    expect(endpointNetworkOf('https://127.0.0.1.nip.io')).toBe('internet')
    expect(endpointNetworkOf('nonsense')).toBe('internet')
  })

  it('gives every kind a preset; cloud presets are https and not editable', () => {
    for (const kind of PROVIDER_KINDS) {
      const preset = PROVIDER_PRESETS[kind]
      expect(preset.kind).toBe(kind)
      if (!preset.baseUrlEditable) {
        expect(preset.defaultBaseUrl.startsWith('https://')).toBe(true)
        expect(preset.apiKey).toBe('required')
      } else if (preset.defaultBaseUrl !== '') {
        expect(checkEndpoint(preset.defaultBaseUrl, unconfirmed)).toMatchObject({
          network: 'this-device',
        })
      }
    }
  })
})

describe('keys, names and model ids', () => {
  it('accepts header-safe keys only', () => {
    expect(isApiKeyShaped('sk-abc_DEF.123')).toBe(true)
    expect(isApiKeyShaped('')).toBe(false)
    expect(isApiKeyShaped('two words')).toBe(false)
    expect(isApiKeyShaped('line\nbreak')).toBe(false)
    expect(isApiKeyShaped('ключ')).toBe(false)
    expect(isApiKeyShaped('k'.repeat(1025))).toBe(false)
  })

  it('hints only long keys, with their last four characters', () => {
    expect(apiKeyHintOf('sk-0123456789abcdefWXYZ')).toBe('WXYZ')
    expect(apiKeyHintOf('short-key')).toBeNull()
  })

  it('cleans names and checks model ids', () => {
    expect(cleanProviderName('\u202eevil\u200b name\u0007 ')).toBe('evil name')
    expect(cleanProviderName('x'.repeat(100))).toHaveLength(64)
    expect(isModelId('llama3.2:3b')).toBe(true)
    expect(isModelId('models/gemini')).toBe(true)
    expect(isModelId('a\u0000b')).toBe(false)
    expect(isModelId('gpt\u202e5')).toBe(false)
    expect(isModelId('gpt\u200b5')).toBe(false)
    // Repeated calls give the same answer (no global-regex state).
    expect(isModelId('gpt\u200b5')).toBe(false)
    expect(isModelId('')).toBe(false)
  })
})
