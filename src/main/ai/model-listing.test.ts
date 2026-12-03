import { describe, expect, it } from 'vitest'
import { ModelProviderError } from '@core/ai/chat-stream'
import type { ModelInfo, ModelProvider } from '@core/ai/types'
import { createModelListing } from './model-listing'
import type { ProviderConfig } from './provider-store'

function config(id: string, changes: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id,
    kind: 'ollama',
    name: id,
    baseUrl: 'http://127.0.0.1:11434',
    enabled: true,
    allowPrivateHttp: false,
    defaultModel: null,
    isDefault: false,
    hasKey: false,
    keyHint: null,
    network: 'this-device',
    location: 'local',
    revision: 0,
    ...changes,
  }
}

type Lister = (signal: AbortSignal) => Promise<readonly ModelInfo[]>

function adapter(id: string, list: Lister): ModelProvider & { calls: number } {
  const provider = {
    id,
    displayName: id,
    location: 'local' as const,
    calls: 0,
    listModels: ({ signal }: { signal: AbortSignal }) => {
      provider.calls += 1
      return list(signal)
    },
    capabilities: () => Promise.reject(new Error('unused')),
    chat: () => {
      throw new Error('unused')
    },
  }
  return provider
}

const models = (id: string) => () =>
  Promise.resolve([{ id: `${id}-model`, displayName: `${id} model`, providerId: id }])

function setup(adapters: (ModelProvider & { calls: number })[], configs: ProviderConfig[]) {
  let clock = 0
  const state = { configs }
  const listing = createModelListing({
    registry: {
      providers: () => adapters,
      configOf: (id) => state.configs.find((entry) => entry.id === id),
      defaultModel: () => null,
    },
    log: { error: () => undefined },
    now: () => clock,
    pickerTimeoutMs: 50,
  })
  return {
    listing,
    state,
    advance: (ms: number) => {
      clock += ms
    },
  }
}

describe('model listing for the picker (M2)', () => {
  it('gives each model its own location when the provider forwards models elsewhere (LLM Hub, D-130)', async () => {
    const hub = {
      ...adapter('hub', () =>
        Promise.resolve([
          { id: 'here', displayName: 'Here', providerId: 'hub' },
          { id: 'nas', displayName: 'On the NAS', providerId: 'hub' },
        ]),
      ),
      modelPlace: (model: string) =>
        model === 'here'
          ? { location: 'local' as const, upstream: '127.0.0.1' }
          : { location: 'remote' as const, upstream: '192.168.1.40' },
    }
    const { listing, state } = setup([hub], [config('hub')])
    const locations = async () =>
      (await listing.available(true)).models.map((model) => [model.modelId, model.location])
    expect(await locations()).toEqual([
      ['here', 'local'],
      ['nas', 'remote'],
    ])
    // A hub off this device makes every model remote.
    state.configs = [config('hub', { location: 'remote', network: 'local-network' })]
    expect(await locations()).toEqual([
      ['here', 'remote'],
      ['nas', 'remote'],
    ])
  })

  it('keeps each provider’s listing for a minute, per connection, unless refreshed', async () => {
    const a = adapter('a', models('a'))
    const { listing, state, advance } = setup([a], [config('a')])
    await listing.available(false)
    await listing.available(false)
    expect(a.calls).toBe(1)
    await listing.available(true)
    expect(a.calls).toBe(2)
    advance(60_001)
    await listing.available(false)
    expect(a.calls).toBe(3)
    // A rename reuses the listing (and shows the new name); a new key or address does not.
    state.configs = [config('a', { name: 'Renamed' })]
    expect((await listing.available(false)).models[0]?.providerName).toBe('Renamed')
    expect(a.calls).toBe(3)
    state.configs = [config('a', { name: 'Renamed', revision: 1 })]
    await listing.available(false)
    expect(a.calls).toBe(4)
  })

  it('shares one listing between concurrent calls', async () => {
    const a = adapter('a', models('a'))
    const { listing } = setup([a], [config('a')])
    const answers = await Promise.all([
      listing.available(false),
      listing.available(true),
      listing.available(false),
    ])
    expect(a.calls).toBe(1)
    expect(new Set(answers).size).toBe(1)
  })

  it('answers without a provider that hangs or fails', async () => {
    const hung = adapter(
      'hung',
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new ModelProviderError('unavailable', 'hung took too long to respond.'))
          })
        }),
    )
    const broken = adapter('broken', () => Promise.reject(new Error('boom')))
    const good = adapter('good', models('good'))
    const { listing } = setup(
      [hung, broken, good],
      [config('hung'), config('broken'), config('good')],
    )
    const answer = await listing.available(false)
    expect(answer.models.map((model) => model.modelId)).toEqual(['good-model'])
    expect(answer.unavailable).toEqual([
      { providerId: 'hung', providerName: 'hung', message: 'hung took too long to respond.' },
      { providerId: 'broken', providerName: 'broken', message: 'broken returned an error.' },
    ])
  })

  it('keeps what Test connection found for the picker', async () => {
    const a = adapter('a', models('a'))
    const { listing } = setup([a], [config('a')])
    expect(await listing.test(a)).toMatchObject({ outcome: 'ok' })
    await listing.available(false)
    expect(a.calls).toBe(1)
  })
})
