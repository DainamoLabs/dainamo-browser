import type { ModelPlace, ModelProvider, ProviderLocation } from '@core/ai/types'

/**
 * Where a model's requests go (D-118, D-122, D-130): the provider's location, unless the
 * provider forwards each model elsewhere (`ModelProvider.modelPlace`, an LLM Hub config).
 * A remote provider's models are always remote; a local one's are what it reports. This is
 * what the picker's "Local"/"Remote", the new-tab page's destination and the page text
 * confirmation all use.
 */
export function modelPlaceOf(
  provider: Pick<ModelProvider, 'modelPlace'>,
  providerLocation: ProviderLocation,
  modelId: string,
): ModelPlace {
  const reported = provider.modelPlace?.(modelId)
  if (reported === undefined) return { location: providerLocation, upstream: null }
  return {
    location: providerLocation === 'remote' ? 'remote' : reported.location,
    upstream: reported.upstream,
  }
}
