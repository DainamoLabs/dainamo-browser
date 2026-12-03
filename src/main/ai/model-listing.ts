import { ModelProviderError } from '@core/ai/chat-stream'
import type { ModelProvider } from '@core/ai/types'
import type { AvailableModels, ListModelsResult } from '@shared/ipc/contract'
import type { Logger } from '../logging'
import type { ModelRegistryService } from './model-registry'
import { modelPlaceOf } from './model-place'
import type { ProviderConfig } from './provider-store'

/** How long "Test connection" waits for a provider (the user is watching that one). */
export const TEST_CONNECTION_TIMEOUT_MS = 30_000
/** How long the browser UI's listing waits for each provider: a hung host is left out. */
export const PICKER_TIMEOUT_MS = 10_000
/** How long a provider's listing is reused by the browser UI's picker (unless refreshed). */
export const LISTING_TTL_MS = 60_000

export interface ModelListingDeps {
  readonly registry: Pick<ModelRegistryService, 'providers' | 'configOf' | 'defaultModel'>
  readonly log: Pick<Logger, 'error'>
  readonly now?: () => number
  readonly ttlMs?: number
  readonly pickerTimeoutMs?: number
  readonly testTimeoutMs?: number
}

export interface ModelListing {
  /**
   * The enabled providers' models for the browser UI's picker (D-110). Calls made while one
   * runs share its answer; each provider's listing is reused for `LISTING_TTL_MS` while its
   * connection, key and enabled state are unchanged, unless `refresh`. Each provider gets
   * `PICKER_TIMEOUT_MS`: one that fails or hangs is reported unavailable, the rest answer.
   */
  available(refresh: boolean): Promise<AvailableModels>
  /** "Test connection": lists one provider now (enabled or not) and keeps the answer. */
  test(adapter: ModelProvider): Promise<ListModelsResult>
}

/** What a listing depends on: when it changes, a kept listing no longer applies. */
const connectionKey = (config: ProviderConfig) =>
  `${config.kind}|${config.baseUrl}|${String(config.enabled)}|${String(config.revision)}`

interface Kept {
  readonly key: string
  readonly expires: number
  readonly result: ListModelsResult
}

/** A provider's models, or a user-safe error (never a response body). */
export async function listProviderModels(
  adapter: ModelProvider,
  timeoutMs: number,
  log: Pick<Logger, 'error'>,
): Promise<ListModelsResult> {
  try {
    const models = await adapter.listModels({ signal: AbortSignal.timeout(timeoutMs) })
    return {
      outcome: 'ok',
      models: models.map((model) => ({ id: model.id, displayName: model.displayName })),
    }
  } catch (error) {
    if (error instanceof ModelProviderError) {
      return { outcome: 'error', code: error.code, message: error.message.slice(0, 500) }
    }
    log.error('listing models failed', { providerId: adapter.id, error })
    return {
      outcome: 'error',
      code: 'unknown',
      message: `${adapter.displayName} returned an error.`,
    }
  }
}

export function createModelListing(deps: ModelListingDeps): ModelListing {
  const now = deps.now ?? Date.now
  const ttl = deps.ttlMs ?? LISTING_TTL_MS
  const kept = new Map<string, Kept>()
  let running: Promise<AvailableModels> | null = null

  const keep = (adapter: ModelProvider, result: ListModelsResult) => {
    const config = deps.registry.configOf(adapter.id)
    if (config === undefined) return
    kept.set(adapter.id, { key: connectionKey(config), expires: now() + ttl, result })
  }

  const fresh = (adapter: ModelProvider): ListModelsResult | undefined => {
    const entry = kept.get(adapter.id)
    const config = deps.registry.configOf(adapter.id)
    if (entry === undefined || config === undefined) return undefined
    if (entry.key !== connectionKey(config) || entry.expires <= now()) {
      kept.delete(adapter.id)
      return undefined
    }
    return entry.result
  }

  const collect = async (refresh: boolean): Promise<AvailableModels> => {
    const adapters = deps.registry.providers()
    const ids = new Set(adapters.map((adapter) => adapter.id))
    for (const id of kept.keys()) if (!ids.has(id)) kept.delete(id)
    const settled = await Promise.allSettled(
      adapters.map(async (adapter) => {
        const known = refresh ? undefined : fresh(adapter)
        if (known !== undefined) return known
        const result = await listProviderModels(
          adapter,
          deps.pickerTimeoutMs ?? PICKER_TIMEOUT_MS,
          deps.log,
        )
        keep(adapter, result)
        return result
      }),
    )
    const models: AvailableModels['models'] = []
    const unavailable: AvailableModels['unavailable'] = []
    settled.forEach((outcome, index) => {
      const adapter = adapters[index]
      if (adapter === undefined) return
      // Names are read now: a rename since the listing shows at once.
      const providerName = deps.registry.configOf(adapter.id)?.name ?? adapter.displayName
      if (outcome.status === 'rejected') {
        const error: unknown = outcome.reason
        deps.log.error('listing models failed', { providerId: adapter.id, error })
        unavailable.push({
          providerId: adapter.id,
          providerName,
          message: `${providerName} returned an error.`,
        })
        return
      }
      const result = outcome.value
      if (result.outcome === 'error') {
        unavailable.push({ providerId: adapter.id, providerName, message: result.message })
        return
      }
      const location = deps.registry.configOf(adapter.id)?.location ?? adapter.location
      for (const model of result.models) {
        models.push({
          providerId: adapter.id,
          providerName,
          modelId: model.id,
          displayName: model.displayName,
          // Per model for providers that forward each one elsewhere (LLM Hub, D-130).
          location: modelPlaceOf(adapter, location, model.id).location,
        })
      }
    })
    return { defaultModel: deps.registry.defaultModel(), models, unavailable }
  }

  return {
    available(refresh) {
      // One listing at a time: concurrent calls (several windows, a double click) share it.
      if (running !== null) return running
      const started = collect(refresh).finally(() => {
        running = null
      })
      running = started
      return started
    },
    async test(adapter) {
      const result = await listProviderModels(
        adapter,
        deps.testTimeoutMs ?? TEST_CONNECTION_TIMEOUT_MS,
        deps.log,
      )
      keep(adapter, result)
      return result
    },
  }
}
