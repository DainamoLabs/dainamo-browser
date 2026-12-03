import { orderedChatEvents } from '@core/ai/chat-stream'
import type {
  ChatErrorCode,
  ChatEvent,
  ChatOptions,
  ChatRequest,
  ModelCapabilities,
  ModelInfo,
  ModelPlace,
  ProviderId,
  ProviderLocation,
  ToolCall,
} from '@core/ai/types'
import {
  cleanDisplayText,
  isModelId,
  MAX_MODEL_ID_LENGTH,
  MAX_MODELS_PER_PROVIDER,
  type ProviderKind,
} from '@shared/ai-providers'
import type { Logger } from '../../logging'
import { providerError, providerErrorMessage, type ProviderErrorDetail } from '../provider-errors'
import { asProviderError, type ProviderFetch, type ProviderHttp } from '../provider-http'

/** What every adapter is built from (one configured provider). */
export interface AdapterOptions {
  readonly id: ProviderId
  readonly kind: ProviderKind
  readonly displayName: string
  readonly location: ProviderLocation
  /** The normalised base URL (`checkEndpoint`). */
  readonly baseUrl: string
  readonly fetch: ProviderFetch
  /** The provider's API key, decrypted for this request only; null if none is set. */
  readonly apiKey: () => Promise<string | null>
  /** A fresh random boundary for untrusted-text blocks (D-113). */
  readonly boundary: () => string
  readonly log: Pick<Logger, 'info' | 'warn'>
  /** Aborted when the provider is removed, disabled or changed: its requests stop. */
  readonly lifetime: AbortSignal
  /** What the adapter learns about models; kept across rebuilds of the same connection. */
  readonly memory: AdapterMemory
  /** The adapter learned that a model's place changed (`memory.places`, LLM Hub, D-130). */
  readonly onPlacesChanged?: () => void
}

export interface ModelLimits {
  readonly contextWindow: number | null
  readonly maxOutputTokens: number | null
}

/**
 * Model facts an adapter learns from the provider (limits from a listing, capabilities):
 * owned by the registry, so a rename or a new default does not forget them (D-110).
 */
export interface AdapterMemory {
  readonly limits: Map<string, ModelLimits>
  readonly capabilities: Map<string, ModelCapabilities>
  /** Where each model's requests go, for providers that forward per model (LLM Hub, D-130). */
  readonly places: Map<string, ModelPlace>
}

/** Models remembered per provider at most (each map). */
export const MAX_REMEMBERED_MODELS = 1000

export function createAdapterMemory(): AdapterMemory {
  return { limits: new Map(), capabilities: new Map(), places: new Map() }
}

/** Remembers `value` for `model`, forgetting everything once the bound is reached. */
export function remember<T>(map: Map<string, T>, model: string, value: T): void {
  if (!map.has(model) && map.size >= MAX_REMEMBERED_MODELS) map.clear()
  map.set(model, value)
}

/** Longest tool-call arguments accumulated from a stream (D-111). */
export const MAX_TOOL_ARGUMENTS_LENGTH = 1024 * 1024
/** Tool calls per response at most. */
export const MAX_TOOL_CALLS = 64
/** Parser bounds for streams: a line, and an SSE event. */
export const STREAM_BOUNDS = { maxLineLength: 2 * 1024 * 1024, maxEventLength: 4 * 1024 * 1024 }

export const DEFAULT_CAPABILITIES: ModelCapabilities = {
  streaming: true,
  tools: false,
  vision: false,
  contextWindow: null,
  maxOutputTokens: null,
}

export function httpFor(
  options: AdapterOptions,
  refineError?: ProviderHttp['refineError'],
): ProviderHttp {
  return {
    fetch: options.fetch,
    name: options.displayName,
    logContext: { providerId: options.id, kind: options.kind },
    log: options.log,
    ...(refineError !== undefined && { refineError }),
  }
}

/** The key, or a `no-key` error when this kind needs one and none is set. */
export async function requiredKey(options: AdapterOptions): Promise<string> {
  const key = await options.apiKey()
  if (key === null) throw providerError('unauthorized', options.displayName, 'no-key')
  return key
}

/**
 * Wraps an adapter's raw event stream: the request stops when the caller's signal or the
 * provider's lifetime ends, the order contract is enforced, thrown errors become user-safe
 * `error` events, and a provider removed mid-stream says so rather than "Stopped".
 */
export async function* chatStream(
  options: AdapterOptions,
  http: ProviderHttp,
  request: ChatRequest,
  chatOptions: ChatOptions,
  raw: (signal: AbortSignal) => AsyncIterable<ChatEvent>,
): AsyncGenerator<ChatEvent, void, undefined> {
  const signal = AbortSignal.any([chatOptions.signal, options.lifetime])
  const unknownMessage = providerErrorMessage('unknown', options.displayName)
  const source = isModelId(request.model)
    ? converted(raw(signal), http, signal)
    : failing(providerError('invalid-request', options.displayName, 'not-found'))
  for await (const event of orderedChatEvents(source, signal, unknownMessage)) {
    if (
      event.kind === 'error' &&
      event.code === 'cancelled' &&
      !chatOptions.signal.aborted &&
      options.lifetime.aborted
    ) {
      yield {
        kind: 'error',
        code: 'unavailable',
        message: providerErrorMessage('unavailable', options.displayName, 'removed'),
      }
      return
    }
    yield event
  }
}

/** A stream that fails before its first event. */
// eslint-disable-next-line require-yield -- it never yields
async function* failing(error: Error): AsyncGenerator<ChatEvent> {
  await Promise.resolve()
  throw error
}

/** Re-throws whatever the raw stream throws as a user-safe provider error. */
async function* converted(
  source: AsyncIterable<ChatEvent>,
  http: ProviderHttp,
  signal: AbortSignal,
): AsyncGenerator<ChatEvent> {
  try {
    yield* source
  } catch (error) {
    throw asProviderError(error, http, signal)
  }
}

/** Runs a list request with the lifetime, converting failures to user-safe errors. */
export async function listWith(
  options: AdapterOptions,
  http: ProviderHttp,
  chatOptions: ChatOptions,
  list: (signal: AbortSignal) => Promise<readonly ModelInfo[]>,
): Promise<readonly ModelInfo[]> {
  const signal = AbortSignal.any([chatOptions.signal, options.lifetime])
  try {
    return await list(signal)
  } catch (error) {
    throw asProviderError(error, http, signal)
  }
}

/** Sorted, de-duplicated, bounded model infos from untrusted ids and names. */
export function modelInfos(
  providerId: ProviderId,
  entries: Iterable<{ readonly id: unknown; readonly displayName?: unknown }>,
): ModelInfo[] {
  const byId = new Map<string, ModelInfo>()
  for (const entry of entries) {
    if (typeof entry.id !== 'string' || !isModelId(entry.id) || byId.has(entry.id)) continue
    // Display names are the provider's text: bidi and zero-width characters are removed.
    const cleaned =
      typeof entry.displayName === 'string'
        ? cleanDisplayText(entry.displayName, MAX_MODEL_ID_LENGTH)
        : ''
    const name = cleaned === '' ? entry.id : cleaned
    byId.set(entry.id, { id: entry.id, displayName: name, providerId })
    if (byId.size >= MAX_MODELS_PER_PROVIDER) break
  }
  return [...byId.values()].sort((a, b) => a.displayName.localeCompare(b.displayName))
}

/** Accumulates streamed tool-call arguments per index, bounded. */
export class ToolCallCollector {
  private readonly calls = new Map<number, { id: string; name: string; json: string }>()
  private total = 0

  constructor(private readonly name: string) {}

  start(index: number, id: string | undefined, name: string | undefined): void {
    if (this.calls.has(index)) return
    if (this.calls.size >= MAX_TOOL_CALLS) {
      throw providerError('unknown', this.name, 'too-large')
    }
    this.calls.set(index, { id: id ?? `call_${String(index)}`, name: name ?? '', json: '' })
  }

  append(index: number, fragment: string, id?: string, name?: string): void {
    this.start(index, id, name)
    const call = this.calls.get(index)
    if (call === undefined) return
    if (id !== undefined && id !== '') call.id = id
    if (name !== undefined && name !== '' && call.name === '') call.name = name
    this.total += fragment.length
    if (this.total > MAX_TOOL_ARGUMENTS_LENGTH) {
      throw providerError('unknown', this.name, 'too-large')
    }
    call.json += fragment
  }

  get size(): number {
    return this.calls.size
  }

  /** The calls in index order, arguments parsed when they are JSON (else the raw text). */
  take(index?: number): ToolCall[] {
    const entries = [...this.calls.entries()]
      .filter(([key]) => index === undefined || key === index)
      .sort(([a], [b]) => a - b)
    for (const [key] of entries) this.calls.delete(key)
    return entries.map(([, call]) => ({
      id: call.id.slice(0, 256),
      name: call.name.slice(0, 256),
      arguments: parseArguments(call.json),
    }))
  }
}

/** Tool arguments as the model produced them: parsed JSON, or the raw text if not JSON. */
export function parseArguments(json: string): unknown {
  if (json.trim() === '') return {}
  try {
    return JSON.parse(json) as unknown
  } catch (error) {
    if (error instanceof SyntaxError) return json
    throw error
  }
}

/** An error event for the end of a stream. */
export function errorEvent(
  code: ChatErrorCode,
  name: string,
  detail?: ProviderErrorDetail,
): ChatEvent {
  return { kind: 'error', code, message: providerErrorMessage(code, name, detail) }
}
