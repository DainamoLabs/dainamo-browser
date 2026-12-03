import { describe, expect, it } from 'vitest'
import {
  defaultModelText,
  destinationText,
  endpointHint,
  keyStatusText,
  keyStorageText,
} from './ai-text'

describe('Settings → AI copy', () => {
  it('says where conversations go', () => {
    expect(
      destinationText({ network: 'this-device', kind: 'ollama', baseUrl: 'http://127.0.0.1:1' }),
    ).toMatch(/stay on it/)
    expect(
      destinationText({
        network: 'local-network',
        kind: 'ollama',
        baseUrl: 'http://192.168.1.2:11434',
      }),
    ).toMatch(/unencrypted/)
    expect(
      destinationText({
        network: 'internet',
        kind: 'openai',
        baseUrl: 'https://api.openai.com/v1',
      }),
    ).toMatch(/sent to OpenAI/)
    expect(
      destinationText({
        network: 'internet',
        kind: 'openai-compatible',
        baseUrl: 'https://models.example.com/v1',
      }),
    ).toMatch(/models\.example\.com/)
  })

  it('hints at address problems as the user types', () => {
    expect(endpointHint('', false)).toEqual({ problem: null, network: null })
    expect(endpointHint('http://example.com', false)).toEqual({
      problem: 'insecure',
      network: null,
    })
    expect(endpointHint('http://10.0.0.2:1234', false).problem).toBe('needs-confirmation')
    expect(endpointHint('http://10.0.0.2:1234', true)).toEqual({
      problem: null,
      network: 'local-network',
    })
  })

  it('describes the key without revealing it', () => {
    expect(keyStatusText({ kind: 'ollama', hasKey: false, keyHint: null })).toBe(
      'No API key needed',
    )
    expect(keyStatusText({ kind: 'openai', hasKey: true, keyHint: 'WXYZ' })).toBe(
      'API key saved (ends in WXYZ)',
    )
    expect(keyStatusText({ kind: 'openai', hasKey: false, keyHint: null })).toMatch(/required/)
    expect(keyStorageText({ available: true, reason: null })).toBeNull()
    expect(keyStorageText({ available: false, reason: 'no-keyring' })).toMatch(/keyring/)
  })

  it('names the default model and its provider', () => {
    expect(
      defaultModelText({
        providers: [
          {
            id: 'ollama-000000000000',
            kind: 'ollama',
            name: 'Desk',
            baseUrl: 'http://127.0.0.1:11434',
            enabled: true,
            allowPrivateHttp: false,
            defaultModel: 'qwen3:8b',
            isDefault: true,
            hasKey: false,
            keyHint: null,
            network: 'this-device',
            location: 'local',
            pageTextWithoutAsking: false,
            tabListsWithoutAsking: false,
          },
        ],
        defaultModel: { providerId: 'ollama-000000000000', modelId: 'qwen3:8b' },
        keyStorage: { available: true, reason: null },
      }),
    ).toBe('qwen3:8b · Desk')
  })
})
