import {
  asRecord,
  arrayField,
  countField,
  parseEventJson,
  SseParser,
  stringField,
} from '@core/ai/stream-parsers'
import type { ChatEvent, ChatRequest, ModelProvider } from '@core/ai/types'
import { prepareConversation, textOf, type PreparedPart } from '@core/ai/untrusted-text'
import { PROVIDER_PRESETS } from '@shared/ai-providers'
import { providerError } from '../provider-errors'
import { requestJson, requestStream, type ProviderHttp } from '../provider-http'
import {
  chatStream,
  DEFAULT_CAPABILITIES,
  errorEvent,
  httpFor,
  listWith,
  modelInfos,
  requiredKey,
  STREAM_BOUNDS,
  ToolCallCollector,
  type AdapterOptions,
} from './adapter-common'

/**
 * OpenAI's Chat Completions API (D-111) and the servers that copy it: LM Studio, llama.cpp's
 * llama-server and any OpenAI-compatible endpoint. `POST {base}/chat/completions` with
 * `stream: true` answers with Server-Sent Events of `chat.completion.chunk` objects and ends
 * with `data: [DONE]`; `GET {base}/models` lists models. The key, if any, goes in
 * `Authorization: Bearer`. OpenAI itself gets `max_completion_tokens` and
 * `stream_options.include_usage`; other servers get the older `max_tokens` and no stream
 * options, which some of them reject. LLM Hub's proxy (P2-5) reuses the stream with its own
 * dialect (`OpenAiDialect`).
 */
export function createOpenAiCompatibleProvider(options: AdapterOptions): ModelProvider {
  const official = options.kind === 'openai'
  const dialect: OpenAiDialect = official ? OFFICIAL_DIALECT : COMPATIBLE_DIALECT
  const keyMode = PROVIDER_PRESETS[options.kind].apiKey
  const http = httpFor(options, refineOpenAiError)

  const headers = async (): Promise<Record<string, string>> => {
    const key = keyMode === 'required' ? await requiredKey(options) : await options.apiKey()
    return {
      accept: official ? 'text/event-stream' : '*/*',
      ...(key !== null && { authorization: `Bearer ${key}` }),
    }
  }

  return {
    id: options.id,
    displayName: options.displayName,
    location: options.location,
    listModels: (chatOptions) =>
      listWith(options, http, chatOptions, async (signal) => {
        const body = await requestJson(
          http,
          `${options.baseUrl}/models`,
          { method: 'GET', headers: { ...(await headers()), accept: 'application/json' } },
          signal,
        )
        const data = arrayField(asRecord(body), 'data')
        return modelInfos(
          options.id,
          data
            .map((entry) => ({ id: asRecord(entry)?.id }))
            .filter((entry) => !official || isOpenAiChatModel(entry.id)),
        )
      }),
    capabilities: () => Promise.resolve({ ...DEFAULT_CAPABILITIES, tools: true }),
    chat: (request, chatOptions) =>
      chatStream(options, http, request, chatOptions, async function* (signal) {
        yield* streamOpenAiChat(
          options,
          http,
          `${options.baseUrl}/chat/completions`,
          openAiRequestBody(request, options.boundary(), dialect),
          await headers(),
          signal,
        )
      }),
  }
}

/** How a server's Chat Completions requests differ (D-111, D-130). */
export interface OpenAiDialect {
  /** `max_completion_tokens` (OpenAI) rather than the older `max_tokens`. */
  readonly maxCompletionTokens: boolean
  /** `stream_options.include_usage`: token counts in the last chunk. */
  readonly includeUsage: boolean
  /** Whether the body names the model (a single-model server behind a proxy needs not). */
  readonly sendModel: boolean
}

const OFFICIAL_DIALECT: OpenAiDialect = {
  maxCompletionTokens: true,
  includeUsage: true,
  sendModel: true,
}
const COMPATIBLE_DIALECT: OpenAiDialect = {
  maxCompletionTokens: false,
  includeUsage: false,
  sendModel: true,
}

/**
 * Streams one Chat Completions request to `url` with `body` (D-111): the events of its SSE
 * answer, ending with `done` or an error. Used by the OpenAI-compatible adapter and LLM Hub's.
 */
export async function* streamOpenAiChat(
  options: AdapterOptions,
  http: ProviderHttp,
  url: string,
  requestBody: Record<string, unknown>,
  headers: Readonly<Record<string, string>>,
  signal: AbortSignal,
): AsyncGenerator<ChatEvent> {
  const body = JSON.stringify(requestBody)
  const parser = new SseParser(STREAM_BOUNDS)
  const tools = new ToolCallCollector(options.displayName)
  let finish: string | null = null
  let usage: { inputTokens: number; outputTokens: number } | null = null
  let finished = false
  const chunks = requestStream(
    http,
    url,
    { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body },
    signal,
  )
  for await (const chunk of chunks) {
    for (const event of parser.push(chunk)) {
      if (event.data === '[DONE]') {
        finished = true
        break
      }
      const record = asRecord(parseEventJson(event.data))
      if (record?.error !== undefined && record.error !== null) {
        throw providerError(errorCodeOf(record.error), options.displayName)
      }
      const usageRecord = asRecord(record?.usage)
      const input = countField(usageRecord, 'prompt_tokens')
      const output = countField(usageRecord, 'completion_tokens')
      if (input !== undefined && output !== undefined) {
        usage = { inputTokens: input, outputTokens: output }
      }
      const choice = asRecord(arrayField(record, 'choices')[0])
      if (choice === null) continue
      const delta = asRecord(choice.delta)
      const text = stringField(delta, 'content')
      if (text !== undefined && text !== '') yield { kind: 'text-delta', text }
      for (const call of arrayField(delta, 'tool_calls')) {
        const callRecord = asRecord(call)
        const fn = asRecord(callRecord?.function)
        const index = countField(callRecord, 'index') ?? tools.size
        tools.append(
          index,
          stringField(fn, 'arguments') ?? '',
          stringField(callRecord, 'id'),
          stringField(fn, 'name'),
        )
      }
      const reason = stringField(choice, 'finish_reason')
      if (reason !== undefined) finish = reason
    }
    if (finished) break
  }
  if (!finished) parser.end()
  if (finish === null) {
    yield errorEvent('unavailable', options.displayName, 'cut-off')
    return
  }
  for (const call of tools.take()) yield { kind: 'tool-call', call }
  if (usage !== null) yield { kind: 'usage', usage }
  switch (finish) {
    case 'length':
      yield { kind: 'done', reason: 'length' }
      return
    case 'tool_calls':
    case 'function_call':
      yield { kind: 'done', reason: 'tool-calls' }
      return
    case 'content_filter':
      yield errorEvent('unknown', options.displayName, 'blocked')
      return
    default:
      yield { kind: 'done', reason: 'stop' }
  }
}

/** The JSON body of a streaming Chat Completions request. */
export function openAiRequestBody(
  request: ChatRequest,
  boundary: string,
  dialect: OpenAiDialect,
): Record<string, unknown> {
  const conversation = prepareConversation(request.messages, boundary)
  const messages: Record<string, unknown>[] = []
  if (conversation.system !== null) messages.push({ role: 'system', content: conversation.system })
  for (const message of conversation.messages) {
    switch (message.role) {
      case 'user':
        messages.push({ role: 'user', content: userContent(message.parts) })
        break
      case 'assistant':
        messages.push({
          role: 'assistant',
          content: textOf(message.parts),
          ...(message.toolCalls.length > 0 && {
            tool_calls: message.toolCalls.map((call) => ({
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
            })),
          }),
        })
        break
      case 'tool':
        messages.push({
          role: 'tool',
          tool_call_id: message.toolCallId,
          content: textOf(message.parts),
        })
        break
    }
  }
  return {
    ...(dialect.sendModel && { model: request.model }),
    messages,
    stream: true,
    ...(dialect.includeUsage && { stream_options: { include_usage: true } }),
    ...(request.temperature !== undefined && { temperature: request.temperature }),
    ...(request.maxOutputTokens !== undefined &&
      (dialect.maxCompletionTokens
        ? { max_completion_tokens: request.maxOutputTokens }
        : { max_tokens: request.maxOutputTokens })),
    ...(request.tools !== undefined &&
      request.tools.length > 0 && {
        tools: request.tools.map((tool) => ({
          type: 'function',
          function: { name: tool.name, description: tool.description, parameters: tool.parameters },
        })),
      }),
  }
}

function userContent(parts: readonly PreparedPart[]): string | Record<string, unknown>[] {
  if (parts.every((part) => part.kind === 'text')) return textOf(parts)
  return parts.map((part) =>
    part.kind === 'text'
      ? { type: 'text', text: part.text }
      : { type: 'image_url', image_url: { url: `data:${part.mimeType};base64,${part.data}` } },
  )
}

/** OpenAI's catalogue lists embedding, audio, image and moderation models too: chat only. */
export function isOpenAiChatModel(id: unknown): boolean {
  if (typeof id !== 'string') return false
  return !/(embedding|whisper|tts|dall-e|moderation|davinci|babbage|transcribe|audio|realtime|image|search|computer-use|sora)/i.test(
    id,
  )
}

/** An error object in a 200 stream (some compatible servers send one). */
function errorCodeOf(error: unknown) {
  const code = stringField(asRecord(error), 'code') ?? stringField(asRecord(error), 'type')
  return code === 'context_length_exceeded' ? ('context-too-long' as const) : ('unknown' as const)
}

/** Codes in OpenAI-style error bodies (`{"error": {"code", "type"}}`) that refine the status. */
export const refineOpenAiError: NonNullable<ProviderHttp['refineError']> = (status, body) => {
  const error = asRecord(asRecord(body)?.error)
  const code = stringField(error, 'code') ?? ''
  const type = stringField(error, 'type') ?? ''
  if (code === 'context_length_exceeded' || type.includes('context_length')) {
    return { code: 'context-too-long' }
  }
  if (code === 'invalid_api_key' || status === 401)
    return { code: 'unauthorized', detail: 'refused-key' }
  if (code === 'insufficient_quota') return { code: 'rate-limited', detail: 'quota' }
  if (code === 'model_not_found') return { code: 'invalid-request', detail: 'not-found' }
  return null
}
