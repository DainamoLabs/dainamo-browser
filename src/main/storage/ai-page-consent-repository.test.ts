import { describe, expect, it } from 'vitest'
import { createAiPageConsentRepository } from './ai-page-consent-repository'
import { createAiProviderRepository } from './ai-provider-repository'
import { openTestDatabase } from './testing'

const provider = (id: string) => ({
  id,
  kind: 'anthropic',
  name: 'Anthropic',
  baseUrl: 'https://api.anthropic.com/v1',
  allowPrivateHttp: false,
  at: 1,
})

describe('AI page consent repository (migration 014, D-122)', () => {
  it('allows, replaces and removes a provider’s consent', async () => {
    const db = openTestDatabase()
    const providers = createAiProviderRepository(db)
    const consents = createAiPageConsentRepository(db)
    await providers.insert(provider('anthropic-000000000001'))
    expect(await consents.all()).toEqual([])
    expect(await consents.allow('anthropic-000000000001', 'https://a.example', 2)).toBe(true)
    expect(await consents.allow('anthropic-000000000001', 'https://api.anthropic.com', 3)).toBe(
      true,
    )
    expect(await consents.all()).toEqual([
      { providerId: 'anthropic-000000000001', origin: 'https://api.anthropic.com' },
    ])
    expect(await consents.remove('anthropic-000000000001')).toBe(true)
    expect(await consents.remove('anthropic-000000000001')).toBe(false)
    expect(await consents.all()).toEqual([])
  })

  it('refuses an unknown provider and forgets a removed one', async () => {
    const db = openTestDatabase()
    const providers = createAiProviderRepository(db)
    const consents = createAiPageConsentRepository(db)
    expect(await consents.allow('anthropic-00000000000f', 'https://api.anthropic.com', 1)).toBe(
      false,
    )
    await providers.insert(provider('anthropic-000000000002'))
    await consents.allow('anthropic-000000000002', 'https://api.anthropic.com', 2)
    await providers.remove('anthropic-000000000002')
    expect(await consents.all()).toEqual([])
  })
})
