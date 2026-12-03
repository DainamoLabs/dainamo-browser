import type { ModelProvider } from '@core/ai/types'
import { PROVIDER_PRESETS } from '@shared/ai-providers'
import type { AdapterOptions } from './adapter-common'
import { createAnthropicProvider } from './anthropic'
import { createGeminiProvider } from './gemini'
import { createLlmHubProvider } from '../llmhub/llmhub-adapter'
import { createOllamaProvider } from './ollama'
import { createOpenAiCompatibleProvider } from './openai-compatible'

/** The adapter for a provider's wire format (D-111). */
export function createAdapter(options: AdapterOptions): ModelProvider {
  switch (PROVIDER_PRESETS[options.kind].wire) {
    case 'ollama':
      return createOllamaProvider(options)
    case 'openai':
      return createOpenAiCompatibleProvider(options)
    case 'anthropic':
      return createAnthropicProvider(options)
    case 'gemini':
      return createGeminiProvider(options)
    case 'llmhub':
      return createLlmHubProvider(options)
  }
}
