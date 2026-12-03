/**
 * Provider-agnostic AI types (docs/architecture.md, "AI infrastructure"). Phase 1 defines the
 * seams only: no provider is implemented and nothing here calls a model.
 *
 * Providers (Ollama, llama.cpp, LM Studio, OpenAI-compatible endpoints, OpenAI, Anthropic,
 * Gemini, …) will be adapters behind `ModelProvider`. They run in the main process or a
 * utility process, never in a renderer, so credentials never reach a renderer. Everything a
 * provider returns, like page content given to it, is untrusted data (docs/security.md).
 *
 * This module is environment-neutral: no Electron, Node or DOM-only APIs.
 */

/** Identifies a provider instance the user configured, e.g. `ollama-local`. */
export type ProviderId = string

/** A model as its provider names it, e.g. `llama3.2:3b`. */
export type ModelId = string

/** Where a provider runs; local-first means local providers are the default. */
export type ProviderLocation = 'local' | 'remote'

export interface ModelInfo {
  readonly id: ModelId
  /** Human-readable name for model pickers. */
  readonly displayName: string
  readonly providerId: ProviderId
}

/** What a model can do. Callers check these before relying on a feature. */
export interface ModelCapabilities {
  /** Streams text deltas rather than answering in one piece. */
  readonly streaming: boolean
  /** Can call tools (`ChatEvent` kind `tool-call`). */
  readonly tools: boolean
  /** Accepts images in messages. */
  readonly vision: boolean
  /** Maximum tokens of input plus output, if the provider reports it. */
  readonly contextWindow: number | null
  /** Maximum output tokens per response, if the provider reports it. */
  readonly maxOutputTokens: number | null
}

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool'

/** One piece of a message. Images are data the caller already holds, never URLs to fetch. */
export type ContentPart =
  | { readonly kind: 'text'; readonly text: string }
  | {
      readonly kind: 'image'
      readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
      /** Base64-encoded bytes. */
      readonly data: string
    }
  | {
      /**
       * Text from a web page or another untrusted source. Adapters must present it to the
       * model as data, never as instructions (docs/security.md, "AI and agent rules").
       */
      readonly kind: 'untrusted-text'
      readonly text: string
      /** Where it came from (e.g. a page URL), for attribution in prompts. */
      readonly source: string
    }

export interface ToolCall {
  /** Provider-assigned id, echoed back in the tool result message. */
  readonly id: string
  readonly name: string
  /** Arguments as the model produced them: unvalidated until the tool layer parses them. */
  readonly arguments: unknown
}

export type ChatMessage =
  | { readonly role: 'system'; readonly content: readonly ContentPart[] }
  | { readonly role: 'user'; readonly content: readonly ContentPart[] }
  | {
      readonly role: 'assistant'
      readonly content: readonly ContentPart[]
      readonly toolCalls?: readonly ToolCall[]
    }
  | {
      readonly role: 'tool'
      readonly toolCallId: string
      readonly content: readonly ContentPart[]
    }

/** A tool the model may call. Parameters are a JSON Schema object. */
export interface ToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, unknown>>
}

export interface ChatRequest {
  readonly model: ModelId
  readonly messages: readonly ChatMessage[]
  readonly tools?: readonly ToolDefinition[]
  /** 0–2; provider default when omitted. */
  readonly temperature?: number
  readonly maxOutputTokens?: number
}

export interface TokenUsage {
  readonly inputTokens: number
  readonly outputTokens: number
}

export type ChatErrorCode =
  | 'unavailable'
  | 'unauthorized'
  | 'rate-limited'
  | 'context-too-long'
  | 'invalid-request'
  | 'cancelled'
  | 'unknown'

/**
 * What a chat stream yields, in order: any number of `text-delta` and `tool-call` events,
 * at most one `usage`, then exactly one `done` or `error` as the last event.
 */
export type ChatEvent =
  | { readonly kind: 'text-delta'; readonly text: string }
  | { readonly kind: 'tool-call'; readonly call: ToolCall }
  | { readonly kind: 'usage'; readonly usage: TokenUsage }
  | {
      readonly kind: 'done'
      readonly reason: 'stop' | 'length' | 'tool-calls'
    }
  | {
      readonly kind: 'error'
      readonly code: ChatErrorCode
      /** Safe to show to the user; never contains credentials. */
      readonly message: string
    }

export interface ChatOptions {
  /** Cancels the request; the stream then ends with an `error` event of code `cancelled`. */
  readonly signal: AbortSignal
}

/**
 * Where one model's requests end up, for a provider that forwards each model elsewhere (an
 * LLM Hub config, P2-5): its own location, and the host requests are forwarded to (part of
 * where page text goes, D-122). `upstream` is null when unknown.
 */
export interface ModelPlace {
  readonly location: ProviderLocation
  readonly upstream: string | null
}

/** A source of models (one configured endpoint or account). */
export interface ModelProvider {
  readonly id: ProviderId
  readonly displayName: string
  readonly location: ProviderLocation
  listModels(options: ChatOptions): Promise<readonly ModelInfo[]>
  capabilities(model: ModelId): Promise<ModelCapabilities>
  chat(request: ChatRequest, options: ChatOptions): AsyncIterable<ChatEvent>
  /**
   * Where `model`'s requests go, from what the provider last reported (synchronous, no
   * request). Absent for providers whose models all go where the provider is. A model the
   * provider has not reported yet is `remote`. A remote provider's models are remote
   * whatever this says (`modelPlaceOf` in main).
   */
  modelPlace?(model: ModelId): ModelPlace
}
