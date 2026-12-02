import type { ModelProvider } from '@core/ai/types'
import type { AvailableModels } from '@shared/ipc/contract'
import type { ModelListing } from '../model-listing'
import type { ModelRegistry, ModelSelection } from '../model-registry-types'
import { createFakeProvider, scriptFromMessage } from './fake-provider'

export interface FakeModelRegistry extends ModelRegistry {
  /** Replaces the providers and the default model, and tells listeners. */
  set(providers: readonly ModelProvider[], defaultModel: ModelSelection | null): void
}

/** A `ModelRegistry` over given providers, for tests (D-119). */
export function createFakeModelRegistry(
  providers: readonly ModelProvider[],
  defaultModel: ModelSelection | null,
): FakeModelRegistry {
  let current = providers
  let fallback = defaultModel
  const listeners = new Set<() => void>()
  return {
    providers: () => current,
    provider: (id) => current.find((provider) => provider.id === id) ?? null,
    defaultModel: () => fallback,
    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set(next, nextDefault) {
      current = next
      fallback = nextDefault
      for (const listener of [...listeners]) listener()
    },
  }
}

/**
 * The e2e tests' models: a local provider (the default with `local`) and a remote one (the
 * default with `remote`), both answering by `scriptFromMessage`; `none` has no providers.
 */
export function createE2eModelRegistry(
  variant: 'local' | 'remote' | 'none' | 'no-default',
): FakeModelRegistry {
  if (variant === 'none') return createFakeModelRegistry([], null)
  const local = createFakeProvider({
    id: 'fake-local',
    displayName: 'Fake Local',
    location: 'local',
    models: [{ id: 'fake-small', displayName: 'Fake Small' }],
    respond: scriptFromMessage,
  })
  const remote = createFakeProvider({
    id: 'fake-cloud',
    displayName: 'Fake Cloud',
    location: 'remote',
    models: [{ id: 'fake-large', displayName: 'Fake Large' }],
    respond: scriptFromMessage,
  })
  return createFakeModelRegistry(
    [local, remote],
    variant === 'no-default'
      ? null
      : variant === 'local'
        ? { providerId: 'fake-local', modelId: 'fake-small' }
        : { providerId: 'fake-cloud', modelId: 'fake-large' },
  )
}

/**
 * A listing over a fake registry (no cache: tests see every call), shaped like P2-1's
 * `ModelListing.available` (D-110).
 */
export function createFakeModelListing(
  registry: Pick<ModelRegistry, 'providers' | 'defaultModel'>,
): Pick<ModelListing, 'available'> & { readonly calls: () => number } {
  let calls = 0
  return {
    calls: () => calls,
    async available() {
      calls += 1
      const providers = registry.providers()
      const settled = await Promise.allSettled(
        providers.map((provider) => provider.listModels({ signal: AbortSignal.timeout(10_000) })),
      )
      const result: {
        models: AvailableModels['models'][number][]
        unavailable: AvailableModels['unavailable'][number][]
      } = { models: [], unavailable: [] }
      settled.forEach((outcome, index) => {
        const provider = providers[index]
        if (provider === undefined) return
        if (outcome.status === 'rejected') {
          result.unavailable.push({
            providerId: provider.id,
            providerName: provider.displayName,
            message: `${provider.displayName} returned an error.`,
          })
          return
        }
        for (const model of outcome.value) {
          result.models.push({
            providerId: provider.id,
            providerName: provider.displayName,
            modelId: model.id,
            displayName: model.displayName,
            location: provider.location,
          })
        }
      })
      return { defaultModel: registry.defaultModel(), ...result }
    },
  }
}
