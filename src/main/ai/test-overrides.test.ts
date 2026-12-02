import { describe, expect, it } from 'vitest'
import { testProviderEndpoints } from './test-overrides'

describe('e2e provider endpoints (D-114)', () => {
  const env = (value: string) => ({ DAINAMO_E2E_AI_ENDPOINTS: value })

  it('redirects cloud kinds to local fixture servers in unpackaged builds', () => {
    expect(
      testProviderEndpoints(
        env('openai=http://127.0.0.1:5001/v1,anthropic=http://127.0.0.1:5002/v1'),
        false,
      ),
    ).toEqual(
      new Map([
        ['openai', 'http://127.0.0.1:5001/v1'],
        ['anthropic', 'http://127.0.0.1:5002/v1'],
      ]),
    )
  })

  it('is ignored in a packaged app', () => {
    expect(testProviderEndpoints(env('openai=http://127.0.0.1:5001/v1'), true)).toBeUndefined()
  })

  it.each([
    'openai=https://evil.example/v1',
    'openai=http://192.168.1.2:5001/v1',
    'openai=http://localhost:5001/v1',
    'openai=http://127.0.0.1:5001/v1?x=1',
    'ollama=http://127.0.0.1:5001',
    'nope=http://127.0.0.1:5001',
    'openai',
    '',
  ])('refuses %s (only cloud kinds, only 127.0.0.1)', (value) => {
    expect(testProviderEndpoints(env(value), false)).toBeUndefined()
  })
})
