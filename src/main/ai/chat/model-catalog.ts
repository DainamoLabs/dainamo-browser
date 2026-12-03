import type { ModelProvider } from '@core/ai/types'
import {
  cleanChatLabel,
  MAX_CHAT_MODELS,
  MAX_FAILED_PROVIDERS,
  MAX_MODEL_ID_LENGTH,
  MAX_MODEL_NAME_LENGTH,
  MAX_PROVIDER_ID_LENGTH,
  MAX_PROVIDER_NAME_LENGTH,
} from '@shared/chat'
import type { ChatModel, ChatModelListing } from '@shared/ipc/contract'
import type { ModelListing } from '../model-listing'
import { modelPlaceOf } from '../model-place'
import type { ModelRegistry, ModelSelection } from '../model-registry-types'

/** Models kept per provider. */
const MAX_MODELS_PER_PROVIDER = 100

export interface ModelCatalog {
  /** A selection's names and location; null if its provider is gone or its ids are unusable. */
  describe(selection: ModelSelection): ChatModel | null
  /** The enabled providers' models (the user opened the picker, D-118). */
  list(): Promise<ChatModelListing>
  /** Whether `selection` may be chosen: in the last listing, or the default model. */
  isChoosable(selection: ModelSelection): boolean
  /** Forgets the last listing (the registry changed). */
  clear(): void
}

/**
 * The models the chat can use (D-118). Listing goes through P2-1's `ModelListing` (D-110),
 * which shares concurrent calls and reuses each provider's answer for a minute: this keeps
 * no cache of its own, only the last answer, to name models and to accept only a model the
 * user was shown. Names are cleaned (`cleanChatLabel`) and bounded; ids that do not fit the
 * IPC bounds are left out. Nothing is listed until the picker asks.
 */
export function createModelCatalog(options: {
  readonly registry: Pick<ModelRegistry, 'provider' | 'defaultModel'>
  readonly listing: Pick<ModelListing, 'available'>
}): ModelCatalog {
  const { registry, listing } = options
  /** The last listing's model names, by provider id, then model id. */
  let known = new Map<string, ReadonlyMap<string, string>>()

  const usableId = (id: string, max: number) => id !== '' && id.length <= max

  const providerName = (provider: ModelProvider) =>
    cleanChatLabel(provider.displayName, MAX_PROVIDER_NAME_LENGTH) || provider.id.slice(0, 40)

  const describe = (selection: ModelSelection): ChatModel | null => {
    if (
      !usableId(selection.providerId, MAX_PROVIDER_ID_LENGTH) ||
      !usableId(selection.modelId, MAX_MODEL_ID_LENGTH)
    ) {
      return null
    }
    const provider = registry.provider(selection.providerId)
    if (provider === null) return null
    const name = known.get(provider.id)?.get(selection.modelId)
    return {
      providerId: provider.id,
      modelId: selection.modelId,
      providerName: providerName(provider),
      modelName: name ?? cleanChatLabel(selection.modelId, MAX_MODEL_NAME_LENGTH),
      // The model's own place (an LLM Hub config forwarded off the hub's machine, D-130).
      location: modelPlaceOf(provider, provider.location, selection.modelId).location,
    }
  }

  return {
    describe,

    async list() {
      const available = await listing.available(false)
      const names = new Map<string, Map<string, string>>()
      const models: ChatModel[] = []
      for (const model of available.models) {
        if (models.length >= MAX_CHAT_MODELS) break
        if (
          !usableId(model.providerId, MAX_PROVIDER_ID_LENGTH) ||
          !usableId(model.modelId, MAX_MODEL_ID_LENGTH)
        ) {
          continue
        }
        // Only providers still enabled (the registry may have changed meanwhile).
        const provider = registry.provider(model.providerId)
        if (provider === null) continue
        const ofProvider = names.get(model.providerId) ?? new Map<string, string>()
        if (ofProvider.size >= MAX_MODELS_PER_PROVIDER || ofProvider.has(model.modelId)) continue
        const modelName =
          cleanChatLabel(model.displayName, MAX_MODEL_NAME_LENGTH) ||
          cleanChatLabel(model.modelId, MAX_MODEL_NAME_LENGTH)
        ofProvider.set(model.modelId, modelName)
        names.set(model.providerId, ofProvider)
        models.push({
          providerId: model.providerId,
          modelId: model.modelId,
          providerName:
            cleanChatLabel(model.providerName, MAX_PROVIDER_NAME_LENGTH) || providerName(provider),
          modelName,
          location: model.location,
        })
      }
      known = names
      const failed = available.unavailable
        .slice(0, MAX_FAILED_PROVIDERS)
        .map(
          (entry) =>
            cleanChatLabel(entry.providerName, MAX_PROVIDER_NAME_LENGTH) ||
            entry.providerId.slice(0, 40),
        )
      return { models, failed }
    },

    isChoosable(selection) {
      if (describe(selection) === null) return false
      const fallback = registry.defaultModel()
      if (
        fallback !== null &&
        fallback.providerId === selection.providerId &&
        fallback.modelId === selection.modelId
      ) {
        return true
      }
      return known.get(selection.providerId)?.has(selection.modelId) === true
    },

    clear() {
      known = new Map()
    },
  }
}
