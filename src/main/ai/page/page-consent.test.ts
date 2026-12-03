import { describe, expect, it, vi } from 'vitest'
import { createAiPageConsentRepository } from '../../storage/ai-page-consent-repository'
import { createAiProviderRepository } from '../../storage/ai-provider-repository'
import { openTestDatabase, testLogger } from '../../storage/testing'
import { createPageConsentStore, needsPageConfirmation } from './page-consent'

describe('page text confirmation (D-122)', () => {
  it('never asks for a local model; asks a remote one until consented, always in private', () => {
    for (const isPrivate of [false, true]) {
      for (const consented of [false, true]) {
        expect(needsPageConfirmation({ location: 'local', isPrivate, consented })).toBe(false)
      }
    }
    expect(needsPageConfirmation({ location: 'remote', isPrivate: false, consented: false })).toBe(
      true,
    )
    expect(needsPageConfirmation({ location: 'remote', isPrivate: false, consented: true })).toBe(
      false,
    )
    expect(needsPageConfirmation({ location: 'remote', isPrivate: true, consented: true })).toBe(
      true,
    )
  })
})

describe('page consent store', () => {
  async function setup() {
    const db = openTestDatabase()
    await createAiProviderRepository(db).insert({
      id: 'anthropic-000000000001',
      kind: 'anthropic',
      name: 'Anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      allowPrivateHttp: false,
      at: 1,
    })
    const repository = createAiPageConsentRepository(db)
    const open = () => createPageConsentStore({ repository, now: () => 5, log: testLogger() })
    return { open, repository }
  }

  it('stores a consent per provider, bound to its endpoint origin, and forgets it', async () => {
    const { open } = await setup()
    const store = await open()
    const changed = vi.fn()
    store.onChange(changed)
    const id = 'anthropic-000000000001'
    expect(store.has(id, 'https://api.anthropic.com')).toBe(false)
    expect(await store.allow(id, 'https://api.anthropic.com')).toBe(true)
    expect(store.has(id, 'https://api.anthropic.com')).toBe(true)
    // The provider's address changed: it asks again.
    expect(store.has(id, 'https://proxy.example')).toBe(false)
    expect(store.has(id, null)).toBe(false)
    // An unknown provider is not stored.
    expect(await store.allow('openai-000000000009', 'https://api.openai.com')).toBe(false)
    expect(changed).toHaveBeenCalledTimes(1)
    // It survives a restart.
    expect((await open()).has(id, 'https://api.anthropic.com')).toBe(true)
    await store.forget(id)
    expect(store.has(id, 'https://api.anthropic.com')).toBe(false)
    expect((await open()).entries().size).toBe(0)
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('drops a choice when its provider moves to another origin or is removed', async () => {
    const { open } = await setup()
    const store = await open()
    const id = 'anthropic-000000000001'
    await store.allow(id, 'https://api.anthropic.com')
    const changed = vi.fn()
    store.onChange(changed)
    // Unchanged: kept.
    store.retain(new Map([[id, 'https://api.anthropic.com']]))
    expect(store.has(id, 'https://api.anthropic.com')).toBe(true)
    expect(changed).not.toHaveBeenCalled()
    // Re-pointed: gone at once, from memory and (soon) from the profile.
    store.retain(new Map([[id, 'https://proxy.example']]))
    expect(store.entries().size).toBe(0)
    expect(changed).toHaveBeenCalledTimes(1)
    await vi.waitFor(async () => {
      expect((await open()).entries().size).toBe(0)
    })
    await store.allow(id, 'https://proxy.example')
    store.retain(new Map())
    expect(store.has(id, 'https://proxy.example')).toBe(false)
  })
})
