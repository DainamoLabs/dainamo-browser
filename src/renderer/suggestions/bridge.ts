import type { SuggestionsBridge } from '@shared/bridge/suggestions-bridge'

/**
 * The dropdown overlay's preload API, accessed through this module rather than a global
 * `Window` augmentation (each renderer app gets a different bridge).
 */
function load(): SuggestionsBridge {
  const candidate = (window as unknown as { dainamo?: SuggestionsBridge }).dainamo
  if (candidate === undefined) throw new Error('Suggestion overlay preload bridge is missing')
  return candidate
}

export const bridge: SuggestionsBridge = load()
