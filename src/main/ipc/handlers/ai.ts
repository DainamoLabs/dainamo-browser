import { endpointOriginOf } from '@shared/ai-providers'
import type { ProvidersState, ProviderView } from '@shared/ipc/contract'
import type { Logger } from '../../logging'
import type { ProviderConfig, ProviderStore } from '../../ai/provider-store'
import type { ModelListing } from '../../ai/model-listing'
import type { ModelRegistryService } from '../../ai/model-registry'
import type { PageConsentStore } from '../../ai/page/page-consent'
import { IpcRejection, type IpcRouter } from '../router'

export interface AiHandlerDeps {
  readonly store: Pick<
    ProviderStore,
    'list' | 'add' | 'update' | 'remove' | 'setKey' | 'clearKey' | 'setDefaultModel' | 'keyStorage'
  >
  readonly registry: Pick<ModelRegistryService, 'adapterOf' | 'defaultModel'>
  readonly listing: ModelListing
  /** "Don't ask again" for page text (P2-3, D-122): shown per provider, and reset here. */
  readonly pageConsent: Pick<PageConsentStore, 'has' | 'forget'>
  readonly log: Pick<Logger, 'warn' | 'error'>
}

/**
 * A provider as a renderer may see it: named fields only, so nothing else of main's
 * configuration (and never a key) can slip into a response or an event.
 */
export function providerView(
  config: ProviderConfig,
  pageConsent: Pick<PageConsentStore, 'has'>,
): ProviderView {
  return {
    id: config.id,
    kind: config.kind,
    name: config.name,
    baseUrl: config.baseUrl,
    enabled: config.enabled,
    allowPrivateHttp: config.allowPrivateHttp,
    defaultModel: config.defaultModel,
    isDefault: config.isDefault,
    hasKey: config.hasKey,
    keyHint: config.keyHint,
    network: config.network,
    location: config.location,
    pageTextWithoutAsking: pageConsent.has(config.id, endpointOriginOf(config.baseUrl)),
  }
}

/** The settings page's snapshot: providers, the default model and key storage. */
export async function providersState(
  store: AiHandlerDeps['store'],
  registry: AiHandlerDeps['registry'],
  pageConsent: AiHandlerDeps['pageConsent'],
): Promise<ProvidersState> {
  const storage = await store.keyStorage()
  return {
    providers: store.list().map((config) => providerView(config, pageConsent)),
    defaultModel: registry.defaultModel(),
    keyStorage: {
      available: storage.available,
      reason: storage.available ? null : storage.reason,
    },
  }
}

/**
 * Model connections (P2-1). Settings (dainamo://settings only) configures providers, keys
 * (write-only) and the default model, and lists a provider's models on "Test connection".
 * The browser UI may only list the enabled providers' models for its picker. The contract
 * restricts each channel to its surface; no response carries a key.
 */
export function registerAiHandlers(router: IpcRouter, deps: AiHandlerDeps): void {
  const { store, registry, listing, pageConsent } = deps

  router.handle('ai:get-providers', () => providersState(store, registry, pageConsent))

  router.handle('ai:add-provider', async (request) => {
    const result = await store.add({
      kind: request.kind,
      allowPrivateHttp: request.allowPrivateHttp,
      ...(request.name !== undefined && { name: request.name }),
      ...(request.baseUrl !== undefined && { baseUrl: request.baseUrl }),
    })
    return result.outcome === 'added'
      ? { outcome: 'added', provider: providerView(result.provider, pageConsent) }
      : result
  })

  router.handle('ai:update-provider', async ({ id, ...changes }) => {
    const result = await store.update(id, {
      ...(changes.name !== undefined && { name: changes.name }),
      ...(changes.baseUrl !== undefined && { baseUrl: changes.baseUrl }),
      ...(changes.enabled !== undefined && { enabled: changes.enabled }),
      ...(changes.allowPrivateHttp !== undefined && { allowPrivateHttp: changes.allowPrivateHttp }),
    })
    return result.outcome === 'updated'
      ? {
          outcome: 'updated',
          provider: providerView(result.provider, pageConsent),
          keyRemoved: result.keyRemoved,
        }
      : result
  })

  router.handle('ai:remove-provider', async ({ id }) => {
    if (!(await store.remove(id))) throw new IpcRejection('invalid-request', 'no such provider')
  })

  router.handle('ai:set-key', ({ id, key }) => store.setKey(id, key))

  router.handle('ai:clear-key', async ({ id }) => {
    await store.clearKey(id)
  })

  router.handle('ai:ask-before-page-text', async ({ id }) => {
    await pageConsent.forget(id)
  })

  router.handle('ai:list-models', ({ id }) => {
    const adapter = registry.adapterOf(id)
    if (adapter === null) throw new IpcRejection('invalid-request', 'no such provider')
    return listing.test(adapter)
  })

  router.handle('ai:set-default-model', async ({ selection }) => ({
    outcome: (await store.setDefaultModel(selection)) ? 'saved' : 'missing',
  }))

  // Coalesced, kept per provider for a minute, bounded per provider (D-110): the browser UI
  // cannot make main contact the providers more than that, however often it asks.
  router.handle('ai:list-available-models', ({ refresh }) => listing.available(refresh))
}
