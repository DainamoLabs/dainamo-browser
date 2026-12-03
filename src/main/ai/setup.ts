import { randomBytes } from 'node:crypto'
import type { ProvidersState } from '@shared/ipc/contract'
import { endpointOriginOf, PROVIDER_PRESETS, type ProviderKind } from '@shared/ai-providers'
import { registerAiHandlers, providersState } from '../ipc/handlers/ai'
import type { IpcRouter } from '../ipc/router'
import type { Logger } from '../logging'
import { loginCipherFor, type SafeStorageLike } from '../passwords/login-cipher'
import type { AiProviderRepository } from '../storage/ai-provider-repository'
import { createAdapter } from './adapters'
import { createModelListing, type ModelListing } from './model-listing'
import { createModelRegistry, type ModelRegistryService } from './model-registry'
import type { PageConsentStore } from './page/page-consent'
import { guardPlainHttp, type HostResolver } from './plain-http-guard'
import type { ProviderFetch } from './provider-http'
import { createProviderStore } from './provider-store'
import { testProviderEndpoints } from './test-overrides'

/**
 * The in-memory partition model providers are contacted through (D-112): never a tab's
 * session, so no cookies, site data, ad blocking or local-network gate of browsing apply,
 * and nothing of it reaches disk.
 */
export const AI_PROVIDERS_PARTITION = 'dainamo-ai-providers'

export interface AiSetupDeps {
  readonly router: IpcRouter
  readonly repository: AiProviderRepository
  /** The providers' partition (`session.fromPartition(AI_PROVIDERS_PARTITION)`): its fetch and host resolver. */
  readonly session: () => { readonly fetch: ProviderFetch } & HostResolver
  readonly safeStorage: SafeStorageLike
  readonly env: Readonly<Record<string, string | undefined>>
  readonly isPackaged: boolean
  readonly platform: NodeJS.Platform
  /** Sends the snapshot to every open dainamo://settings page. */
  readonly emitToSettings: (state: ProvidersState) => void
  /** Tells every browser UI that the models changed (its picker re-reads). */
  readonly emitToBrowserUis: () => void
  /** "Don't ask again" for page text (P2-3): Settings shows and resets it per provider. */
  readonly pageConsent: PageConsentStore
  /** "Don't ask again" for tab titles and addresses (P3-4, D-152), shown and reset likewise. */
  readonly tabListConsent: PageConsentStore
  readonly log: Logger
}

export interface AiFeature {
  readonly registry: ModelRegistryService
  /** The browser UI's model listing (shared with the chat's picker, P2-2). */
  readonly listing: ModelListing
  /**
   * Calls `listener` when an adapter learns that a model's place changed (an LLM Hub
   * config's host, D-130), so the chat can re-describe its model. Returns an unsubscribe.
   */
  onModelPlacesChanged(listener: () => void): () => void
  dispose(): void
}

/**
 * Model connections (P2-1, D-110 to D-114): stored providers, their keys (the password
 * manager's encryption rules), one adapter each behind the ModelRegistry, and the IPC of
 * Settings → AI. Nothing is contacted until the user adds a provider and asks for something.
 */
/** What the browser UI's model list depends on: enabled providers' connections, the default. */
function modelsSignature(registry: ModelRegistryService): string {
  return JSON.stringify([
    registry
      .providers()
      .map((adapter) => [adapter.id, registry.configOf(adapter.id)?.revision ?? -1]),
    registry.defaultModel(),
  ])
}

export async function setupAi(deps: AiSetupDeps): Promise<AiFeature> {
  const { log } = deps
  const cipher = loginCipherFor(deps)
  const endpoints = testProviderEndpoints(deps.env, deps.isPackaged)
  const fixedBaseUrl = (kind: ProviderKind) =>
    endpoints?.get(kind) ?? PROVIDER_PRESETS[kind].defaultBaseUrl
  const store = await createProviderStore({
    repository: deps.repository,
    cipher,
    fixedBaseUrl,
    newId: (kind) => `${kind}-${randomBytes(6).toString('hex')}`,
    now: Date.now,
    log,
  })
  // One session for every provider, created on first use. Plain http to a name is checked
  // against its resolved addresses before each request (D-112).
  let providerSession: ({ readonly fetch: ProviderFetch } & HostResolver) | undefined
  const sessionOf = () => (providerSession ??= deps.session())
  const providerFetch = guardPlainHttp((url, init) => sessionOf().fetch(url, init), sessionOf)
  const placeListeners = new Set<() => void>()
  const placesChanged = () => {
    for (const listener of [...placeListeners]) {
      try {
        listener()
      } catch (error) {
        log.error('a model place listener failed', { error })
      }
    }
  }
  const registry = createModelRegistry({
    store,
    createAdapter: (config, lifetime, memory) =>
      createAdapter({
        id: config.id,
        kind: config.kind,
        displayName: config.name,
        location: config.location,
        baseUrl: config.baseUrl,
        fetch: providerFetch,
        // Bound to this adapter's own origin: a key is only ever sent where it was entered.
        apiKey: () => store.apiKey(config.id, endpointOriginOf(config.baseUrl)),
        boundary: () => randomBytes(16).toString('hex'),
        log,
        lifetime,
        memory,
        onPlacesChanged: placesChanged,
      }),
    log,
  })
  const listing = createModelListing({ registry, log })
  const { pageConsent, tabListConsent } = deps
  const consents = { pageConsent, tabListConsent }
  registerAiHandlers(deps.router, { store, registry, listing, ...consents, log })
  const emitSettings = () => {
    providersState(store, registry, consents).then(deps.emitToSettings, (error: unknown) => {
      log.error('could not tell settings pages of a model provider change', { error })
    })
  }
  const stopWatchingConsent = pageConsent.onChange(emitSettings)
  const stopWatchingTabLists = tabListConsent.onChange(emitSettings)
  // A choice holds for a provider at one address (D-122, D-152): drop it when that changes.
  const pruneConsents = () => {
    const origins = new Map(
      store.list().map((config) => [config.id, endpointOriginOf(config.baseUrl)]),
    )
    pageConsent.retain(origins)
    tabListConsent.retain(origins)
  }
  pruneConsents()
  // The browser UI hears of changes that can change its model list, not of renames.
  let lastModels = modelsSignature(registry)
  const unsubscribe = registry.onChange(() => {
    pruneConsents()
    emitSettings()
    const models = modelsSignature(registry)
    if (models === lastModels) return
    lastModels = models
    deps.emitToBrowserUis()
  })
  // The packaged smoke test reads this line: a packaged app never uses the e2e substitutes.
  log.info('model connections ready', {
    providers: store.list().length,
    encryption: cipher.kind,
    testEndpoints: endpoints !== undefined,
  })
  return {
    registry,
    listing,
    onModelPlacesChanged(listener) {
      placeListeners.add(listener)
      return () => {
        placeListeners.delete(listener)
      }
    },
    dispose() {
      placeListeners.clear()
      stopWatchingConsent()
      stopWatchingTabLists()
      unsubscribe()
      registry.dispose()
    },
  }
}
