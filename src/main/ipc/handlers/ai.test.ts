import { beforeEach, describe, expect, it } from 'vitest'
import { endpointOriginOf, PROVIDER_PRESETS, type ProviderKind } from '@shared/ai-providers'
import { createAdapter } from '../../ai/adapters'
import { fakeFetch, respond, type FakeFetch } from '../../ai/adapters/test-support'
import { createModelListing } from '../../ai/model-listing'
import { createModelRegistry } from '../../ai/model-registry'
import { createProviderStore, type ProviderStore } from '../../ai/provider-store'
import { createPageConsentStore, type PageConsentStore } from '../../ai/page/page-consent'
import { createTestCipher } from '../../passwords/login-cipher'
import {
  createAiPageConsentRepository,
  createAiTabListConsentRepository,
} from '../../storage/ai-page-consent-repository'
import { createAiProviderRepository } from '../../storage/ai-provider-repository'
import { openTestDatabase, testLogger } from '../../storage/testing'
import { registerAiHandlers } from './ai'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

const KEY = 'sk-ipc-test-abcdefghij0987'
let router: TestRouter
let store: ProviderStore
let fetch: FakeFetch
let pageConsent: PageConsentStore
let tabListConsent: PageConsentStore

const silent = { info: () => undefined, warn: () => undefined, error: () => undefined }

beforeEach(async () => {
  router = createTestRouter()
  let next = 0
  const db = openTestDatabase()
  store = await createProviderStore({
    repository: createAiProviderRepository(db),
    cipher: createTestCipher(),
    fixedBaseUrl: (kind: ProviderKind) => PROVIDER_PRESETS[kind].defaultBaseUrl,
    newId: (kind) => `${kind}-${(next++).toString(16).padStart(12, '0')}`,
    now: () => 1,
    log: silent,
  })
  fetch = fakeFetch((url) =>
    url.endsWith('/api/tags')
      ? respond(200, JSON.stringify({ models: [{ name: 'llama3.2:3b' }, { name: 'qwen3:8b' }] }))
      : respond(401, JSON.stringify({ error: { message: `bad key ${KEY}` } })),
  )
  const registry = createModelRegistry({
    store,
    createAdapter: (config, lifetime, memory) =>
      createAdapter({
        id: config.id,
        kind: config.kind,
        displayName: config.name,
        location: config.location,
        baseUrl: config.baseUrl,
        fetch,
        apiKey: () => store.apiKey(config.id, endpointOriginOf(config.baseUrl)),
        boundary: () => '0123456789abcdef0123456789abcdef',
        log: silent,
        lifetime,
        memory,
      }),
    log: silent,
  })
  const listing = createModelListing({ registry, log: silent })
  pageConsent = await createPageConsentStore({
    repository: createAiPageConsentRepository(db),
    now: () => 1,
    log: testLogger(),
  })
  tabListConsent = await createPageConsentStore({
    repository: createAiTabListConsentRepository(db),
    now: () => 1,
    log: testLogger(),
    subject: 'tab lists',
  })
  registerAiHandlers(router.router, {
    store,
    registry,
    listing,
    pageConsent,
    tabListConsent,
    log: silent,
  })
})

const ok = (value: unknown) => ({ ok: true, value })
const settings = (channel: string, payload?: unknown) =>
  router.call(channel, SENDERS.settings, payload)

async function addProvider(kind: ProviderKind): Promise<string> {
  const result = (await settings('ai:add-provider', { kind, allowPrivateHttp: false })) as {
    value: { provider: { id: string } }
  }
  return result.value.provider.id
}

describe('AI IPC (P2-1)', () => {
  it('adds a provider, lists its models on request and sets the default model', async () => {
    expect(await settings('ai:get-providers')).toEqual(
      ok({ providers: [], defaultModel: null, keyStorage: { available: true, reason: null } }),
    )
    // Nothing is contacted until the user asks.
    const id = await addProvider('ollama')
    expect(fetch.requests).toHaveLength(0)
    expect(await settings('ai:list-models', { id })).toEqual(
      ok({
        outcome: 'ok',
        models: [
          { id: 'llama3.2:3b', displayName: 'llama3.2:3b' },
          { id: 'qwen3:8b', displayName: 'qwen3:8b' },
        ],
      }),
    )
    expect(
      await settings('ai:set-default-model', {
        selection: { providerId: id, modelId: 'qwen3:8b' },
      }),
    ).toEqual(ok({ outcome: 'saved' }))
    expect(
      await router.call('ai:list-available-models', SENDERS.chrome, { refresh: false }),
    ).toEqual(
      ok({
        defaultModel: { providerId: id, modelId: 'qwen3:8b' },
        models: [
          {
            providerId: id,
            providerName: 'Ollama',
            modelId: 'llama3.2:3b',
            displayName: 'llama3.2:3b',
            location: 'local',
          },
          {
            providerId: id,
            providerName: 'Ollama',
            modelId: 'qwen3:8b',
            displayName: 'qwen3:8b',
            location: 'local',
          },
        ],
        unavailable: [],
      }),
    )
    // Cleared: no default, and none taken from elsewhere (L5, D-110).
    expect(await settings('ai:set-default-model', { selection: null })).toEqual(
      ok({ outcome: 'saved' }),
    )
    expect(await settings('ai:get-providers')).toMatchObject(ok({ defaultModel: null }))
  })

  it('never returns a key: not from set-key, the provider list, errors or the picker', async () => {
    const id = await addProvider('openai')
    const saved = await settings('ai:set-key', { id, key: KEY })
    expect(saved).toEqual(ok({ outcome: 'saved' }))
    const responses = [
      saved,
      await settings('ai:get-providers'),
      await settings('ai:list-models', { id }),
      await router.call('ai:list-available-models', SENDERS.chrome, { refresh: false }),
      await settings('ai:update-provider', { id, name: 'Work' }),
    ]
    for (const response of responses) expect(JSON.stringify(response)).not.toContain(KEY)
    expect(responses[1]).toMatchObject({
      value: { providers: [{ id, hasKey: true, keyHint: '0987' }] },
    })
    expect(responses[2]).toMatchObject({ value: { outcome: 'error', code: 'unauthorized' } })
    // The key was sent to the provider, in a header.
    expect(fetch.requests[0]?.init.headers.authorization).toBe(`Bearer ${KEY}`)
  })

  it('gives the browser UI no addresses or keys, and reports unavailable providers', async () => {
    const id = await addProvider('anthropic')
    const listed = await router.call('ai:list-available-models', SENDERS.chrome, { refresh: false })
    expect(listed).toEqual(
      ok({
        defaultModel: null,
        models: [],
        unavailable: [
          {
            providerId: id,
            providerName: 'Anthropic',
            message: expect.stringMatching(/API key/) as string,
          },
        ],
      }),
    )
    expect(JSON.stringify(listed)).not.toContain('api.anthropic.com')
  })

  it('updates, clears the key of and removes a provider', async () => {
    const id = await addProvider('lmstudio')
    await settings('ai:set-key', { id, key: KEY })
    expect(
      await settings('ai:update-provider', { id, baseUrl: 'https://lm.example.com/v1' }),
    ).toMatchObject(ok({ outcome: 'updated', keyRemoved: true, provider: { hasKey: false } }))
    expect(
      await settings('ai:update-provider', { id, baseUrl: 'http://lm.example.com/v1' }),
    ).toEqual(ok({ outcome: 'invalid-url', reason: 'insecure' }))
    await settings('ai:set-key', { id, key: KEY })
    expect(await settings('ai:clear-key', { id })).toEqual(ok(undefined))
    expect(store.get(id)?.hasKey).toBe(false)
    expect(await settings('ai:remove-provider', { id })).toEqual(ok(undefined))
    expect(store.list()).toEqual([])
    expect(await settings('ai:remove-provider', { id })).toMatchObject(invalid)
    expect(await settings('ai:list-models', { id })).toMatchObject(invalid)
  })

  it.each([
    ['ai:add-provider', { kind: 'nope', allowPrivateHttp: false }],
    ['ai:add-provider', { kind: 'ollama' }],
    ['ai:add-provider', { kind: 'ollama', allowPrivateHttp: false, extra: 1 }],
    ['ai:add-provider', { kind: 'ollama', allowPrivateHttp: false, baseUrl: 'x'.repeat(513) }],
    ['ai:add-provider', { kind: 'ollama', allowPrivateHttp: false, name: 'x'.repeat(65) }],
    ['ai:update-provider', { id: 'ollama-000000000000' }],
    ['ai:update-provider', { id: '../etc', name: 'x' }],
    ['ai:set-key', { id: 'openai-000000000000', key: '' }],
    ['ai:set-key', { id: 'openai-000000000000', key: 'k'.repeat(1025) }],
    ['ai:set-key', { id: 'openai-000000000000' }],
    ['ai:list-models', { id: 42 }],
    ['ai:set-default-model', { selection: { providerId: 'ollama-000000000000', modelId: '' } }],
    ['ai:set-default-model', { selection: { providerId: 'ollama-000000000000', modelId: 'a\nb' } }],
    ['ai:set-default-model', {}],
  ])('rejects an invalid %s payload', async (channel, payload) => {
    expect(await settings(channel, payload)).toMatchObject(invalid)
  })

  it('keeps configuration and keys to dainamo://settings, the model list to the browser UI', async () => {
    const id = await addProvider('openai')
    const settingsOnly: readonly (readonly [string, unknown])[] = [
      ['ai:get-providers', undefined],
      ['ai:add-provider', { kind: 'ollama', allowPrivateHttp: false }],
      ['ai:update-provider', { id, name: 'Renamed', enabled: false }],
      ['ai:remove-provider', { id }],
      ['ai:set-key', { id, key: KEY }],
      ['ai:clear-key', { id }],
      ['ai:list-models', { id }],
      ['ai:set-default-model', { selection: { providerId: id, modelId: 'gpt' } }],
      ['ai:set-default-model', { selection: null }],
      ['ai:ask-before-page-text', { id }],
      ['ai:ask-before-tab-lists', { id }],
    ]
    const others = [
      SENDERS.chrome,
      SENDERS.newtab,
      SENDERS.passwords,
      SENDERS.history,
      SENDERS.suggestions,
      SENDERS.unknown,
    ]
    for (const [channel, payload] of settingsOnly) {
      for (const sender of others) {
        expect(await router.call(channel, sender, payload)).toMatchObject(forbidden)
      }
    }
    for (const sender of [SENDERS.settings, SENDERS.newtab, SENDERS.suggestions]) {
      expect(
        await router.call('ai:list-available-models', sender, { refresh: false }),
      ).toMatchObject(forbidden)
    }
    // Nothing changed and nothing was contacted.
    expect(store.list()).toMatchObject([{ id, name: 'OpenAI', enabled: true, hasKey: false }])
    expect(fetch.requests).toHaveLength(0)
  })

  it('shows and resets "Don’t ask again" for page text, bound to the provider’s origin (D-122)', async () => {
    const id = await addProvider('anthropic')
    const shown = async () => {
      const result = (await settings('ai:get-providers')) as {
        value: { providers: { id: string; pageTextWithoutAsking: boolean }[] }
      }
      return result.value.providers.find((provider) => provider.id === id)?.pageTextWithoutAsking
    }
    expect(await shown()).toBe(false)
    expect(await pageConsent.allow(id, 'https://elsewhere.example')).toBe(true)
    // Given for another origin: it does not count for this provider.
    expect(await shown()).toBe(false)
    expect(await pageConsent.allow(id, 'https://api.anthropic.com')).toBe(true)
    expect(await shown()).toBe(true)
    expect(await settings('ai:ask-before-page-text', { id })).toEqual(ok(undefined))
    expect(await shown()).toBe(false)
    expect(pageConsent.has(id, 'https://api.anthropic.com')).toBe(false)
    expect(await settings('ai:ask-before-page-text', { id: 'not an id' })).toMatchObject(invalid)
  })

  it('shows and resets "Don’t ask again" for tab lists apart from page text (D-152)', async () => {
    const id = await addProvider('anthropic')
    const shown = async () => {
      const result = (await settings('ai:get-providers')) as {
        value: {
          providers: {
            id: string
            pageTextWithoutAsking: boolean
            tabListsWithoutAsking: boolean
          }[]
        }
      }
      const provider = result.value.providers.find((candidate) => candidate.id === id)
      return [provider?.pageTextWithoutAsking, provider?.tabListsWithoutAsking]
    }
    expect(await shown()).toEqual([false, false])
    expect(await tabListConsent.allow(id, 'https://api.anthropic.com')).toBe(true)
    // One choice does not grant the other.
    expect(await shown()).toEqual([false, true])
    expect(pageConsent.has(id, 'https://api.anthropic.com')).toBe(false)
    expect(await pageConsent.allow(id, 'https://api.anthropic.com')).toBe(true)
    expect(await settings('ai:ask-before-tab-lists', { id })).toEqual(ok(undefined))
    expect(await shown()).toEqual([true, false])
    expect(await settings('ai:ask-before-tab-lists', { id: 'not an id' })).toMatchObject(invalid)
  })

  it('reuses the picker’s listing for a minute, refreshes on request, and shares concurrent calls', async () => {
    await addProvider('ollama')
    const list = (refresh: boolean) =>
      router.call('ai:list-available-models', SENDERS.chrome, { refresh })
    const [first, second] = await Promise.all([list(false), list(false)])
    expect(first).toEqual(second)
    expect(fetch.requests).toHaveLength(1)
    await list(false)
    expect(fetch.requests).toHaveLength(1)
    await list(true)
    expect(fetch.requests).toHaveLength(2)
  })
})
