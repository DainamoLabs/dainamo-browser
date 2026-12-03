import { ModelProviderError } from '@core/ai/chat-stream'
import type { ChatEvent, ChatRequest, ModelPlace, ModelProvider } from '@core/ai/types'
import { isHubConfigId, type HubAction } from '@shared/llm-hub'
import { providerError } from '../provider-errors'
import {
  asProviderError,
  LIST_LIMITS,
  requestJson,
  type HttpLimits,
  type ProviderHttp,
} from '../provider-http'
import {
  chatStream,
  DEFAULT_CAPABILITIES,
  httpFor,
  listWith,
  modelInfos,
  remember,
  type AdapterOptions,
} from '../adapters/adapter-common'
import {
  openAiRequestBody,
  refineOpenAiError,
  streamOpenAiChat,
  type OpenAiDialect,
} from '../adapters/openai-compatible'
import { hubErrorDetail, parseHubConfig, parseHubConfigs, type HubConfig } from './hub-api'

/**
 * Start, stop and restart: the hub starts a process (quick) or stops one (up to 15 s while it
 * waits for the process to exit).
 */
export const CONTROL_LIMITS: HttpLimits = {
  headersTimeoutMs: 30_000,
  idleTimeoutMs: 30_000,
  totalTimeoutMs: 45_000,
  maxBytes: 8 * 1024 * 1024,
}

/**
 * Chat through the hub's proxy (D-130): llama-server serves one model, so the body names
 * none (as the hub's own chat page does); usage is asked for so the hub can count tokens.
 */
const HUB_DIALECT: OpenAiDialect = {
  maxCompletionTokens: false,
  includeUsage: true,
  sendModel: false,
}

export type HubControlResult =
  | { readonly outcome: 'done'; readonly config: HubConfig }
  /** The hub has no such config (any more). */
  | { readonly outcome: 'missing' }
  /** The hub refused (a port in use, a missing model file, llama-server not found…). */
  | { readonly outcome: 'refused'; readonly reason: string | null }

/** What Dainamo asks of a hub besides chat (D-131, D-132). Every call is a user's action. */
export interface LlmHubClient {
  /** Every config with its state (`GET /api/configs`). */
  readonly configs: (signal: AbortSignal) => Promise<readonly HubConfig[]>
  /** One config's state (`GET /api/configs/{id}`); null if the hub has no such config. */
  readonly config: (id: string, signal: AbortSignal) => Promise<HubConfig | null>
  /** Asks the hub to start, stop or restart a config's server. */
  readonly control: (
    id: string,
    action: HubAction,
    signal: AbortSignal,
  ) => Promise<HubControlResult>
}

/** A provider of kind `llmhub`: models are its configs, and it can be controlled. */
export interface LlmHubProvider extends ModelProvider {
  readonly hub: LlmHubClient
}

export function isLlmHubProvider(provider: ModelProvider | null): provider is LlmHubProvider {
  return provider !== null && 'hub' in provider
}

/**
 * The hub's host check (TrustedHostMiddleware) answers 400 with the plain text "Invalid host
 * header": only that is explained as the host check (D-130).
 */
const refineHubError: NonNullable<ProviderHttp['refineError']> = (status, _body, plain) =>
  status === 400 && plain?.trim() === 'Invalid host header'
    ? { code: 'unavailable', detail: 'hub-host' }
    : null

/** A config the hub has not reported yet: treated as remote (page text asks first, D-130). */
const UNKNOWN_PLACE: ModelPlace = { location: 'remote', upstream: null }

/**
 * LLM Hub (P2-5, D-130): a local FastAPI app managing llama.cpp servers. Models are its
 * server configs (id: the config's id; name: the config's name). Chat goes through the hub's
 * per-config OpenAI-compatible proxy, `{base}/api/configs/{id}/v1/chat/completions`, with
 * P2-1's OpenAI stream code, so the hub counts tokens. The proxy forwards to the config's
 * `host`, so each config has its own place (`modelPlace`): remote when that host is not the
 * hub's machine, or before the hub has reported the config. The hub has no authentication: no key
 * is ever sent. Requests use the same transport as every provider (D-112: the providers'
 * session, no redirects, bounded), and the hub's answers are parsed as untrusted (D-131).
 * Dainamo never starts a process itself: start and stop are requests to the hub.
 */
export function createLlmHubProvider(options: AdapterOptions): LlmHubProvider {
  const http = httpFor(options, refineHubError)
  const chatHttp = httpFor(
    options,
    (status, body, plain) =>
      refineHubError(status, body, plain) ?? refineOpenAiError(status, body, plain),
  )
  const base = options.baseUrl
  const { places } = options.memory

  /** Remembers where each config's chat goes; tells the app when that changed. */
  const placed = <T extends HubConfig | readonly HubConfig[]>(found: T): T => {
    let changed = false
    const list: readonly HubConfig[] = 'id' in found ? [found] : found
    for (const config of list) {
      const known = places.get(config.id)
      if (known?.location === config.upstreamLocation && known.upstream === config.upstream) {
        continue
      }
      remember(places, config.id, { location: config.upstreamLocation, upstream: config.upstream })
      changed = true
    }
    if (changed) options.onPlacesChanged?.()
    return found
  }
  const configUrl = (id: string) => `${base}/api/configs/${encodeURIComponent(id)}`
  const jsonHeaders = { accept: 'application/json' }

  const configs = async (signal: AbortSignal) => {
    const body = await requestJson(
      http,
      `${base}/api/configs`,
      { method: 'GET', headers: jsonHeaders },
      signal,
    )
    const parsed = parseHubConfigs(body)
    if (parsed === null) throw providerError('unknown', options.displayName, 'malformed')
    return placed(parsed)
  }

  /** Runs `request`, with the provider's lifetime, as a user-safe error on failure. */
  const guarded = async <T>(
    signal: AbortSignal,
    request: (combined: AbortSignal) => Promise<T>,
  ): Promise<T> => {
    const combined = AbortSignal.any([signal, options.lifetime])
    try {
      return await request(combined)
    } catch (error) {
      throw asProviderError(error, http, combined)
    }
  }

  /** A request whose 404 means "no such config" and whose error detail is kept. */
  const configRequest = async (
    url: string,
    method: 'GET' | 'POST',
    signal: AbortSignal,
    limits: HttpLimits,
  ): Promise<
    | { readonly ok: true; readonly body: unknown }
    | { readonly ok: false; readonly status: number; readonly reason: string | null }
  > => {
    // The error response's status and detail, kept by the transport's refinement hook.
    const captured: { failure: { status: number; reason: string | null } | null } = {
      failure: null,
    }
    const capturing: ProviderHttp = {
      ...http,
      refineError: (status, body, plain) => {
        captured.failure = { status, reason: hubErrorDetail(body) }
        return refineHubError(status, body, plain)
      },
    }
    try {
      return {
        ok: true,
        body: await requestJson(capturing, url, { method, headers: jsonHeaders }, signal, limits),
      }
    } catch (error) {
      const { failure } = captured
      if (failure !== null && [404, 409, 500].includes(failure.status)) {
        return { ok: false, ...failure }
      }
      throw error
    }
  }

  const hub: LlmHubClient = {
    configs: (signal) => guarded(signal, configs),

    config: (id, signal) =>
      guarded(signal, async (combined) => {
        if (!isHubConfigId(id)) return null
        const answer = await configRequest(configUrl(id), 'GET', combined, LIST_LIMITS)
        if (!answer.ok) {
          if (answer.status === 404) return null
          throw providerError('unavailable', options.displayName)
        }
        const config = parseHubConfig(answer.body)
        if (config === null) throw providerError('unknown', options.displayName, 'malformed')
        return placed(config)
      }),

    control: (id, action, signal) =>
      guarded(signal, async (combined): Promise<HubControlResult> => {
        if (!isHubConfigId(id)) return { outcome: 'missing' }
        const answer = await configRequest(
          `${configUrl(id)}/${action}`,
          'POST',
          combined,
          CONTROL_LIMITS,
        )
        if (!answer.ok) {
          if (answer.status === 404) return { outcome: 'missing' }
          return { outcome: 'refused', reason: answer.reason }
        }
        const config = parseHubConfig(answer.body)
        if (config === null) throw providerError('unknown', options.displayName, 'malformed')
        return { outcome: 'done', config: placed(config) }
      }),
  }

  /**
   * Why a chat could not start, from the config's state now: a stopped or loading model says
   * so (nothing is started for the user, D-132). Null when the state does not explain it.
   */
  const explain = async (id: string, signal: AbortSignal): Promise<ModelProviderError | null> => {
    let config: HubConfig | null
    try {
      config = await hub.config(id, signal)
    } catch (error) {
      if (signal.aborted) throw error
      return null
    }
    if (config === null) return providerError('invalid-request', options.displayName, 'hub-missing')
    switch (config.state) {
      case 'stopped':
      case 'failed':
        return providerError('unavailable', config.name, 'hub-stopped')
      case 'loading':
        return providerError('unavailable', config.name, 'hub-loading')
      case 'unreachable':
        return providerError('unavailable', config.name, 'hub-unreachable')
      case 'ready':
        return null
    }
  }

  async function* chat(request: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    if (!isHubConfigId(request.model)) {
      throw providerError('invalid-request', options.displayName, 'not-found')
    }
    let started = false
    try {
      for await (const event of streamOpenAiChat(
        options,
        chatHttp,
        `${configUrl(request.model)}/v1/chat/completions`,
        openAiRequestBody(request, options.boundary(), HUB_DIALECT),
        { accept: 'text/event-stream' },
        signal,
      )) {
        started = true
        yield event
      }
    } catch (error) {
      // The proxy answers 502 when the config's server is not running, 503 while it loads,
      // 404 for an unknown config: say which, rather than "couldn't reach".
      if (
        !started &&
        !signal.aborted &&
        error instanceof ModelProviderError &&
        (error.code === 'unavailable' || error.code === 'invalid-request')
      ) {
        throw (await explain(request.model, signal)) ?? error
      }
      throw error
    }
  }

  return {
    id: options.id,
    displayName: options.displayName,
    location: options.location,
    hub,
    listModels: (chatOptions) =>
      listWith(options, http, chatOptions, async (signal) =>
        modelInfos(
          options.id,
          (await configs(signal)).map((config) => ({ id: config.id, displayName: config.name })),
        ),
      ),
    capabilities: () => Promise.resolve(DEFAULT_CAPABILITIES),
    // Where the hub's proxy sends the config's chat (its `host`), as last reported (D-130).
    modelPlace: (model) => places.get(model) ?? UNKNOWN_PLACE,
    chat: (request, chatOptions) =>
      chatStream(options, chatHttp, request, chatOptions, (signal) => chat(request, signal)),
  }
}
