import type { ModelId, ModelProvider, ProviderId } from '@core/ai/types'

/** A model of a configured provider: what a conversation is sent to. */
export interface ModelSelection {
  readonly providerId: ProviderId
  readonly modelId: ModelId
}

/**
 * The shared seam between model connections (P2-1) and their consumers (chat, P2-2, and
 * later milestones): docs/phase-2-plan.md, "Shared seam", final shape in D-110.
 */
export interface ModelRegistry {
  /** Configured, enabled providers (adapters implementing `ModelProvider`). */
  providers(): readonly ModelProvider[]
  provider(id: ProviderId): ModelProvider | null
  /** The user's default model, or null when nothing is configured. */
  defaultModel(): ModelSelection | null
  /** Fires when providers, keys or the default model change. Returns an unsubscribe. */
  onChange(listener: () => void): () => void
}
