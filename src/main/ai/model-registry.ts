import type { ModelProvider } from '@core/ai/types'
import type { Logger } from '../logging'
import {
  createAdapterMemory,
  type AdapterMemory,
  type AdapterOptions,
} from './adapters/adapter-common'
import type { ModelRegistry, ModelSelection } from './model-registry-types'
import type { ProviderConfig, ProviderStore } from './provider-store'

export type { ModelRegistry, ModelSelection } from './model-registry-types'

/** The registry, plus what Settings needs and the app's cleanup. */
export interface ModelRegistryService extends ModelRegistry {
  /** A provider's adapter whether or not it is enabled (Settings' "Test connection"). */
  adapterOf(id: string): ModelProvider | null
  /** The configuration behind a provider (location, network, model), never its key. */
  configOf(id: string): ProviderConfig | undefined
  /** Stops every request in flight and forgets the adapters. */
  dispose(): void
}

export interface ModelRegistryDeps {
  readonly store: Pick<ProviderStore, 'list' | 'get' | 'onChange'>
  /**
   * Builds an adapter (`createAdapter`) for a configuration, a lifetime and the memory it
   * keeps (model limits, capabilities), which outlives rebuilds that keep the connection.
   */
  readonly createAdapter: (
    config: ProviderConfig,
    lifetime: AbortSignal,
    memory: AdapterMemory,
  ) => ModelProvider
  readonly log: Pick<Logger, 'error'>
}

interface Entry {
  readonly adapter: ModelProvider
  readonly config: ProviderConfig
  readonly lifetime: AbortController
  readonly memory: AdapterMemory
}

/** What, when it changes, must stop the provider's requests in flight. */
const connectionOf = (config: ProviderConfig) =>
  `${config.kind}|${config.baseUrl}|${String(config.enabled)}|${String(config.revision)}`

/**
 * The ModelRegistry (docs/phase-2-plan.md, D-110): one adapter per configured provider,
 * rebuilt when its configuration changes. A provider that is removed, disabled, re-pointed
 * or whose key changes gets a new lifetime: requests of the old one stop at once (they end
 * with an `unavailable` "removed or changed" error). A rename keeps requests running.
 */
export function createModelRegistry(deps: ModelRegistryDeps): ModelRegistryService {
  const entries = new Map<string, Entry>()
  const listeners = new Set<() => void>()

  const rebuild = () => {
    const seen = new Set<string>()
    for (const config of deps.store.list()) {
      seen.add(config.id)
      const current = entries.get(config.id)
      if (current?.config === config) continue
      const sameConnection =
        current !== undefined && connectionOf(current.config) === connectionOf(config)
      if (current !== undefined && !sameConnection) current.lifetime.abort()
      if (sameConnection && current.config.name === config.name) {
        // Only the default model changed: the adapter stays as it is.
        entries.set(config.id, { ...current, config })
        continue
      }
      // A rename rebuilds the adapter (its name is in its messages) but keeps its requests
      // and what it learned (model limits, capabilities).
      const lifetime = sameConnection ? current.lifetime : new AbortController()
      const memory = sameConnection ? current.memory : createAdapterMemory()
      entries.set(config.id, {
        adapter: deps.createAdapter(config, lifetime.signal, memory),
        config,
        lifetime,
        memory,
      })
    }
    for (const [id, entry] of entries) {
      if (seen.has(id)) continue
      entry.lifetime.abort()
      entries.delete(id)
    }
  }

  rebuild()
  const unsubscribe = deps.store.onChange(() => {
    rebuild()
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        deps.log.error('a model registry listener failed', { error })
      }
    }
  })

  const enabled = () => [...entries.values()].filter((entry) => entry.config.enabled)

  return {
    providers: () => enabled().map((entry) => entry.adapter),
    provider(id) {
      const entry = entries.get(id)
      return entry?.config.enabled === true ? entry.adapter : null
    },
    defaultModel(): ModelSelection | null {
      // The user's choice or nothing: never another provider's model in its place (D-110),
      // so disabling or removing a local default cannot make a remote model the default.
      const chosen = [...entries.values()].find((entry) => entry.config.isDefault)
      if (!chosen?.config.enabled) return null
      const modelId = chosen.config.defaultModel
      return modelId === null ? null : { providerId: chosen.config.id, modelId }
    },
    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    adapterOf: (id) => entries.get(id)?.adapter ?? null,
    configOf: (id) => entries.get(id)?.config,
    dispose() {
      unsubscribe()
      listeners.clear()
      for (const entry of entries.values()) entry.lifetime.abort()
      entries.clear()
    },
  }
}

/** Adapter options for a configuration (the transport, key and boundary from setup). */
export type AdapterOptionsFor = (
  config: ProviderConfig,
  lifetime: AbortSignal,
  memory: AdapterMemory,
) => AdapterOptions
