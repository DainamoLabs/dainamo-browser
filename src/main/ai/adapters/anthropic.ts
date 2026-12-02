import {
  arrayField,
  asRecord,
  countField,
  parseEventJson,
  SseParser,
  stringField,
} from '@core/ai/stream-parsers'
import type { ChatEvent, ChatRequest, ModelCapabilities, ModelProvider } from '@core/ai/types'
import { prepareConversation, type PreparedPart } from '@core/ai/untrusted-text'
import { isModelId } from '@shared/ai-providers'
import { providerError } from '../provider-errors'
import { requestJson, requestStream, type ProviderHttp } from '../provider-http'
import {
  chatStream,
  DEFAULT_CAPABILITIES,
  errorEvent,
  remember,
  httpFor,
  listWith,
  modelInfos,
  requiredKey,
  STREAM_BOUNDS,
  ToolCallCollector,
  type AdapterOptions,
} from './adapter-common'

/**
 * The API version sent in `anthropic-version` (D-111): the current one. It no longer takes
 * sampling parameters (`temperature`, `top_p`, `top_k`), so `ChatRequest.temperature` is not
 * sent to Anthropic.
 */
export const ANTHROPIC_API_VERSION = '2026-10-21'

/**
 * `max_tokens` is required. Before a model listing told the model's own limit (then that is
 * used), this bound, which every Claude model accepts.
 */
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 4096

/**
 * Anthropic's Messages API (D-111): `POST {base}/messages` with `stream: true` answers with
 * Server-Sent Events (`message_start`, `content_block_start`/`_delta`/`_stop`,
 * `message_delta`, `message_stop`, `ping`, `error`); `GET {base}/models` lists models with
 * their limits. The key goes in `x-api-key`.
 */
export function createAnthropicProvider(options: AdapterOptions): ModelProvider {
  const http = httpFor(options, refineAnthropicError)
  const limits = options.memory.limits

  const headers = async (): Promise<Record<string, string>> => ({
    'x-api-key': await requiredKey(options),
    'anthropic-version': ANTHROPIC_API_VERSION,
  })

  return {
    id: options.id,
    displayName: options.displayName,
    location: options.location,
    listModels: (chatOptions) =>
      listWith(options, http, chatOptions, async (signal) => {
        const body = await requestJson(
          http,
          `${options.baseUrl}/models?limit=1000`,
          { method: 'GET', headers: { ...(await headers()), accept: 'application/json' } },
          signal,
        )
        const entries = arrayField(asRecord(body), 'data').map((entry) => {
          const record = asRecord(entry)
          const id = stringField(record, 'id')
          if (id !== undefined && isModelId(id)) {
            remember(limits, id, {
              contextWindow: countField(record, 'max_input_tokens') ?? null,
              maxOutputTokens: countField(record, 'max_tokens') ?? null,
            })
          }
          return { id, displayName: stringField(record, 'display_name') }
        })
        return modelInfos(options.id, entries)
      }),
    capabilities: (model): Promise<ModelCapabilities> =>
      Promise.resolve({
        ...DEFAULT_CAPABILITIES,
        tools: true,
        vision: true,
        ...limits.get(model),
      }),
    chat: (request, chatOptions) =>
      chatStream(options, http, request, chatOptions, async function* (signal) {
        // The caller's bound, else the model's own limit once a listing told it, else a
        // bound every Claude model accepts.
        const maxTokens =
          request.maxOutputTokens ??
          limits.get(request.model)?.maxOutputTokens ??
          ANTHROPIC_DEFAULT_MAX_TOKENS
        yield* streamChat(options, http, request, signal, maxTokens, await headers())
      }),
  }
}

async function* streamChat(
  options: AdapterOptions,
  http: ProviderHttp,
  request: ChatRequest,
  signal: AbortSignal,
  maxTokens: number,
  headers: Record<string, string>,
): AsyncGenerator<ChatEvent> {
  const body = JSON.stringify(anthropicRequestBody(request, options.boundary(), maxTokens))
  const parser = new SseParser(STREAM_BOUNDS)
  const tools = new ToolCallCollector(options.displayName)
  const toolBlocks = new Set<number>()
  let inputTokens: number | null = null
  let outputTokens: number | null = null
  let stopReason: string | null = null
  const chunks = requestStream(
    http,
    `${options.baseUrl}/messages`,
    {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json', accept: 'text/event-stream' },
      body,
    },
    signal,
  )
  for await (const chunk of chunks) {
    for (const event of parser.push(chunk)) {
      const record = asRecord(parseEventJson(event.data))
      const type = stringField(record, 'type') ?? event.event
      switch (type) {
        case 'message_start': {
          const usage = asRecord(asRecord(record?.message)?.usage)
          inputTokens = countField(usage, 'input_tokens') ?? inputTokens
          outputTokens = countField(usage, 'output_tokens') ?? outputTokens
          break
        }
        case 'content_block_start': {
          const index = countField(record, 'index') ?? 0
          const block = asRecord(record?.content_block)
          const blockType = stringField(block, 'type')
          if (blockType === 'tool_use') {
            toolBlocks.add(index)
            tools.start(index, stringField(block, 'id'), stringField(block, 'name'))
          } else if (blockType === 'text') {
            const text = stringField(block, 'text')
            if (text !== undefined && text !== '') yield { kind: 'text-delta', text }
          }
          break
        }
        case 'content_block_delta': {
          const index = countField(record, 'index') ?? 0
          const delta = asRecord(record?.delta)
          const deltaType = stringField(delta, 'type')
          if (deltaType === 'text_delta') {
            const text = stringField(delta, 'text')
            if (text !== undefined && text !== '') yield { kind: 'text-delta', text }
          } else if (deltaType === 'input_json_delta' && toolBlocks.has(index)) {
            tools.append(index, stringField(delta, 'partial_json') ?? '')
          }
          // Thinking, signature and citation deltas are not part of the answer's text.
          break
        }
        case 'content_block_stop': {
          const index = countField(record, 'index') ?? 0
          if (toolBlocks.has(index)) {
            for (const call of tools.take(index)) yield { kind: 'tool-call', call }
          }
          break
        }
        case 'message_delta': {
          stopReason = stringField(asRecord(record?.delta), 'stop_reason') ?? stopReason
          outputTokens = countField(asRecord(record?.usage), 'output_tokens') ?? outputTokens
          break
        }
        case 'message_stop': {
          if (inputTokens !== null || outputTokens !== null) {
            yield {
              kind: 'usage',
              usage: { inputTokens: inputTokens ?? 0, outputTokens: outputTokens ?? 0 },
            }
          }
          yield finalEvent(stopReason, toolBlocks.size > 0, options.displayName)
          return
        }
        case 'error': {
          const errorType = stringField(asRecord(record?.error), 'type')
          throw errorType === 'overloaded_error'
            ? providerError('unavailable', options.displayName)
            : errorType === 'rate_limit_error'
              ? providerError('rate-limited', options.displayName)
              : providerError('unknown', options.displayName)
        }
        default:
          // `ping` and event types added later.
          break
      }
    }
  }
  parser.end()
  yield errorEvent('unavailable', options.displayName, 'cut-off')
}

function finalEvent(stopReason: string | null, sawTools: boolean, name: string): ChatEvent {
  switch (stopReason) {
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return { kind: 'done', reason: 'length' }
    case 'tool_use':
      return { kind: 'done', reason: 'tool-calls' }
    case 'refusal':
      return errorEvent('unknown', name, 'blocked')
    default:
      return { kind: 'done', reason: sawTools ? 'tool-calls' : 'stop' }
  }
}

/** The JSON body of a streaming Messages request. */
export function anthropicRequestBody(
  request: ChatRequest,
  boundary: string,
  maxTokens: number,
): Record<string, unknown> {
  const conversation = prepareConversation(request.messages, boundary)
  const messages: { role: 'user' | 'assistant'; content: Record<string, unknown>[] }[] = []
  const add = (role: 'user' | 'assistant', blocks: Record<string, unknown>[]) => {
    if (blocks.length === 0) return
    const last = messages.at(-1)
    // Consecutive messages of one role become one (tool results follow as user content).
    if (last?.role === role) last.content.push(...blocks)
    else messages.push({ role, content: blocks })
  }
  for (const message of conversation.messages) {
    switch (message.role) {
      case 'user':
        add('user', blocksOf(message.parts))
        break
      case 'assistant':
        add('assistant', [
          ...blocksOf(message.parts),
          ...message.toolCalls.map((call) => ({
            type: 'tool_use',
            id: call.id,
            name: call.name,
            input: asRecord(call.arguments) ?? {},
          })),
        ])
        break
      case 'tool':
        add('user', [
          {
            type: 'tool_result',
            tool_use_id: message.toolCallId,
            content: blocksOf(message.parts),
          },
        ])
        break
    }
  }
  return {
    model: request.model,
    max_tokens: maxTokens,
    ...(conversation.system !== null && { system: conversation.system }),
    messages,
    stream: true,
    ...(request.tools !== undefined &&
      request.tools.length > 0 && {
        tools: request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters,
        })),
      }),
  }
}

/** Content blocks; empty text is dropped (the API refuses empty text blocks). */
function blocksOf(parts: readonly PreparedPart[]): Record<string, unknown>[] {
  return parts.flatMap((part): Record<string, unknown>[] => {
    if (part.kind === 'text') return part.text === '' ? [] : [{ type: 'text', text: part.text }]
    return [
      { type: 'image', source: { type: 'base64', media_type: part.mimeType, data: part.data } },
    ]
  })
}

/** Error bodies (`{"type": "error", "error": {"type", "message"}}`) that refine the status. */
export const refineAnthropicError: NonNullable<ProviderHttp['refineError']> = (status, body) => {
  const error = asRecord(asRecord(body)?.error)
  const type = stringField(error, 'type') ?? ''
  const message = stringField(error, 'message') ?? ''
  if (type === 'authentication_error' || status === 401) {
    return { code: 'unauthorized', detail: 'refused-key' }
  }
  if (type === 'billing_error') return { code: 'rate-limited', detail: 'quota' }
  if (type === 'overloaded_error' || status === 529) return { code: 'unavailable' }
  if (
    status === 400 &&
    /prompt is too long|too many tokens|context (window|length)/i.test(message)
  ) {
    return { code: 'context-too-long' }
  }
  return null
}
