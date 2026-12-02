import { describe, expect, it } from 'vitest'
import type { ModelProvider } from '@core/ai/types'
import type { AdapterMemory } from './adapters/adapter-common'
import { createModelRegistry } from './model-registry'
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

function fakeStore(initial: ProviderConfig[]) {
  let configs = initial
  const listeners = new Set<() => void>()
  return {
    list: () => configs,
    get: (id: string) => configs.find((entry) => entry.id === id),
    onChange(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set(next: ProviderConfig[]) {
      configs = next
      for (const listener of listeners) listener()
    },
    listeners,
  }
}

function setup(initial: ProviderConfig[]) {
  const store = fakeStore(initial)
  const lifetimes = new Map<string, AbortSignal[]>()
  const memories = new Map<string, AdapterMemory[]>()
  const registry = createModelRegistry({
    store,
    createAdapter: (entry, lifetime, memory): ModelProvider => {
      lifetimes.set(entry.id, [...(lifetimes.get(entry.id) ?? []), lifetime])
      memories.set(entry.id, [...(memories.get(entry.id) ?? []), memory])
      return {
        id: entry.id,
        displayName: entry.name,
        location: entry.location,
        listModels: () => Promise.resolve([]),
        capabilities: () => Promise.reject(new Error('unused')),
        chat: () => ({
          [Symbol.asyncIterator]: () => {
            throw new Error('unused')
          },
        }),
      }
    },
    log: { error: () => undefined },
  })
  return { store, registry, lifetimes, memories }
}

describe('ModelRegistry (D-110)', () => {
  it('offers enabled providers only, but Settings can reach any', () => {
    const { registry } = setup([config('a'), config('b', { enabled: false })])
    expect(registry.providers().map((provider) => provider.id)).toEqual(['a'])
    expect(registry.provider('a')?.id).toBe('a')
    expect(registry.provider('b')).toBeNull()
    expect(registry.adapterOf('b')?.id).toBe('b')
    expect(registry.provider('missing')).toBeNull()
  })

  it('gives the user’s default model or none: never another provider’s (M1)', () => {
    const { store, registry } = setup([
      config('ollama', { defaultModel: 'llama', isDefault: true }),
      config('openai', { location: 'remote', network: 'internet', defaultModel: 'gpt' }),
    ])
    expect(registry.defaultModel()).toEqual({ providerId: 'ollama', modelId: 'llama' })
    // The local default disabled: no default, not the remote model.
    store.set([
      config('ollama', { defaultModel: 'llama', isDefault: true, enabled: false }),
      config('openai', { location: 'remote', network: 'internet', defaultModel: 'gpt' }),
    ])
    expect(registry.defaultModel()).toBeNull()
    // Removed: still none.
    store.set([config('openai', { location: 'remote', network: 'internet', defaultModel: 'gpt' })])
    expect(registry.defaultModel()).toBeNull()
    // A default provider without a model: none.
    store.set([config('ollama', { isDefault: true })])
    expect(registry.defaultModel()).toBeNull()
  })

  it('keeps adapters and what they learned across renames and default changes (L6)', () => {
    const { store, registry, memories } = setup([config('a')])
    const adapter = registry.provider('a')
    store.set([config('a', { defaultModel: 'm', isDefault: true })])
    expect(registry.provider('a')).toBe(adapter)
    store.set([config('a', { defaultModel: 'm', isDefault: true, name: 'Renamed' })])
    expect(registry.provider('a')).not.toBe(adapter)
    expect(new Set(memories.get('a'))).toHaveProperty('size', 1)
    store.set([config('a', { name: 'Renamed', revision: 1 })])
    expect(new Set(memories.get('a'))).toHaveProperty('size', 2)
  })

  it('stops a provider’s requests when it is removed, disabled, re-pointed or re-keyed', () => {
    const { store, registry, lifetimes } = setup([config('a'), config('b')])
    const first = lifetimes.get('a')?.[0]
    // A rename keeps requests running.
    store.set([config('a', { name: 'Renamed' }), config('b')])
    expect(first?.aborted).toBe(false)
    expect(registry.provider('a')?.displayName).toBe('Renamed')
    store.set([config('a', { revision: 1 }), config('b')])
    expect(first?.aborted).toBe(true)
    const second = lifetimes.get('a')?.at(-1)
    store.set([config('a', { revision: 1, baseUrl: 'http://127.0.0.1:1' }), config('b')])
    expect(second?.aborted).toBe(true)
    const b = lifetimes.get('b')?.[0]
    store.set([config('a', { revision: 1, baseUrl: 'http://127.0.0.1:1' })])
    expect(b?.aborted).toBe(true)
    expect(registry.adapterOf('b')).toBeNull()
  })

  it('notifies listeners of changes and stops everything on dispose', () => {
    const { store, registry, lifetimes } = setup([config('a')])
    let calls = 0
    const unsubscribe = registry.onChange(() => {
      calls += 1
    })
    store.set([config('a', { name: 'x' })])
    expect(calls).toBe(1)
    unsubscribe()
    store.set([config('a', { name: 'y' })])
    expect(calls).toBe(1)
    registry.dispose()
    expect(lifetimes.get('a')?.at(-1)?.aborted).toBe(true)
    expect(store.listeners.size).toBe(0)
    expect(registry.providers()).toEqual([])
  })
})
