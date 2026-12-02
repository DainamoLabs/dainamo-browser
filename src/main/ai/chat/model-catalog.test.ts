import { describe, expect, it } from 'vitest'
import { createFakeProvider, type FakeModel } from '../testing/fake-provider'
import { createFakeModelListing, createFakeModelRegistry } from '../testing/fake-registry'
import { createModelCatalog } from './model-catalog'

const provider = (
  id: string,
  models: readonly FakeModel[],
  options: { displayName?: string; listFails?: boolean; location?: 'local' | 'remote' } = {},
) =>
  createFakeProvider({
    id,
    displayName: options.displayName ?? id,
    location: options.location ?? 'local',
    models,
    respond: () => [],
    ...(options.listFails !== undefined && { listFails: options.listFails }),
  })

describe('model catalog', () => {
  it('lists nothing until asked, then every provider with cleaned names', async () => {
    const local = provider('ollama', [
      { id: 'llama3', displayName: 'Llama \u202E3\u0000' },
      { id: '', displayName: 'no id' },
      { id: 'x'.repeat(300), displayName: 'too long an id' },
      { id: 'qwen', displayName: '   ' },
      { id: 'qwen', displayName: 'listed twice' },
    ])
    const remote = provider('cloud', [{ id: 'big', displayName: 'Big' }], {
      displayName: 'Cloud \u2066Co',
      location: 'remote',
    })
    const down = provider('down', [], { listFails: true, displayName: 'Down Inc' })
    const registry = createFakeModelRegistry([local, remote, down], {
      providerId: 'ollama',
      modelId: 'llama3',
    })
    const listing = createFakeModelListing(registry)
    const catalog = createModelCatalog({ registry, listing })
    // Describing the default needs no request.
    expect(catalog.describe({ providerId: 'ollama', modelId: 'llama3' })).toEqual({
      providerId: 'ollama',
      modelId: 'llama3',
      providerName: 'ollama',
      modelName: 'llama3',
      location: 'local',
    })
    expect(listing.calls()).toBe(0)
    expect(await catalog.list()).toEqual({
      models: [
        {
          providerId: 'ollama',
          modelId: 'llama3',
          providerName: 'ollama',
          modelName: 'Llama 3',
          location: 'local',
        },
        {
          providerId: 'ollama',
          modelId: 'qwen',
          providerName: 'ollama',
          modelName: 'qwen',
          location: 'local',
        },
        {
          providerId: 'cloud',
          modelId: 'big',
          providerName: 'Cloud Co',
          modelName: 'Big',
          location: 'remote',
        },
      ],
      failed: ['Down Inc'],
    })
    expect(catalog.describe({ providerId: 'ollama', modelId: 'llama3' })?.modelName).toBe('Llama 3')
  })

  it('keeps no cache of its own, and accepts only listed models or the default', async () => {
    const local = provider('ollama', [{ id: 'a', displayName: 'A' }])
    const registry = createFakeModelRegistry([local], { providerId: 'ollama', modelId: 'dflt' })
    const listing = createFakeModelListing(registry)
    const catalog = createModelCatalog({ registry, listing })
    expect(catalog.isChoosable({ providerId: 'ollama', modelId: 'a' })).toBe(false)
    expect(catalog.isChoosable({ providerId: 'ollama', modelId: 'dflt' })).toBe(true)
    await catalog.list()
    await catalog.list()
    // Every open of the picker asks the listing, whose cache (P2-1's) decides.
    expect(listing.calls()).toBe(2)
    expect(catalog.isChoosable({ providerId: 'ollama', modelId: 'a' })).toBe(true)
    expect(catalog.isChoosable({ providerId: 'ollama', modelId: 'b' })).toBe(false)
    expect(catalog.isChoosable({ providerId: 'other', modelId: 'a' })).toBe(false)
    catalog.clear()
    expect(catalog.isChoosable({ providerId: 'ollama', modelId: 'a' })).toBe(false)
    // A provider disabled since the listing is left out.
    const stale = createModelCatalog({
      registry: createFakeModelRegistry([], null),
      listing,
    })
    expect((await stale.list()).models).toEqual([])
  })
})
