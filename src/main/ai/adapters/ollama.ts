import {
  arrayField,
  asRecord,
  countField,
  NdjsonParser,
  stringField,
} from '@core/ai/stream-parsers'
import type { ChatEvent, ChatRequest, ModelCapabilities, ModelProvider } from '@core/ai/types'
import { prepareConversation, textOf } from '@core/ai/untrusted-text'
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
  STREAM_BOUNDS,
  type AdapterOptions,
} from './adapter-common'

/**
 * Ollama's native API (D-111): `POST {base}/api/chat` streams newline-delimited JSON
 * (`message.content` deltas, then a line with `done: true`, `done_reason` and token counts);
 * `GET {base}/api/tags` lists the installed models; `POST {base}/api/show` describes one
 * (its `capabilities` and `<arch>.context_length`). No key: Ollama has no authentication.
 */
export function createOllamaProvider(options: AdapterOptions): ModelProvider {
  const http = httpFor(options)
  const capabilityCache = options.memory.capabilities

  return {
    id: options.id,
    displayName: options.displayName,
    location: options.location,
    listModels: (chatOptions) =>
      listWith(options, http, chatOptions, async (signal) => {
        const body = await requestJson(
          http,
          `${options.baseUrl}/api/tags`,
          { method: 'GET', headers: { accept: 'application/json' } },
          signal,
        )
        return modelInfos(
          options.id,
          arrayField(asRecord(body), 'models').map((entry) => {
            const record = asRecord(entry)
            return { id: stringField(record, 'model') ?? stringField(record, 'name') }
          }),
        )
      }),
    async capabilities(model) {
      const cached = capabilityCache.get(model)
      if (cached !== undefined) return cached
      const signal = AbortSignal.any([options.lifetime, AbortSignal.timeout(20_000)])
      let capabilities: ModelCapabilities
      try {
        const body = await requestJson(
          http,
          `${options.baseUrl}/api/show`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ model }),
          },
          signal,
        )
        capabilities = ollamaCapabilities(body)
      } catch (error) {
        // Unknown capabilities are reported as the conservative defaults (logged by the
        // transport); they are not remembered, so a later call asks again.
        options.log.info('could not read an Ollama model description', {
          providerId: options.id,
          error: error instanceof Error ? error.name : 'unknown',
        })
        return DEFAULT_CAPABILITIES
      }
      remember(capabilityCache, model, capabilities)
      return capabilities
    },
    chat: (request, chatOptions) =>
      chatStream(options, http, request, chatOptions, (signal) =>
        streamChat(options, http, request, signal),
      ),
  }
}

/** Capabilities from an `/api/show` answer. */
export function ollamaCapabilities(body: unknown): ModelCapabilities {
  const record = asRecord(body)
  const listed = arrayField(record, 'capabilities').filter(
    (value): value is string => typeof value === 'string',
  )
  const info = asRecord(record?.model_info)
  let contextWindow: number | null = null
  for (const [key, value] of Object.entries(info ?? {})) {
    if (
      key.endsWith('.context_length') &&
      typeof value === 'number' &&
      Number.isSafeInteger(value)
    ) {
      contextWindow = value > 0 ? value : null
      break
    }
  }
  return {
    streaming: true,
    tools: listed.includes('tools'),
    vision: listed.includes('vision'),
    contextWindow,
    maxOutputTokens: null,
  }
}

async function* streamChat(
  options: AdapterOptions,
  http: ProviderHttp,
  request: ChatRequest,
  signal: AbortSignal,
): AsyncGenerator<ChatEvent> {
  const body = JSON.stringify(ollamaRequestBody(request, options.boundary()))
  const parser = new NdjsonParser(STREAM_BOUNDS.maxLineLength)
  let callCount = 0
  let sawToolCall = false
  const chunks = requestStream(
    http,
    `${options.baseUrl}/api/chat`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body,
    },
    signal,
  )
  const handle = function* (value: unknown): Generator<ChatEvent, boolean> {
    const record = asRecord(value)
    const error = stringField(record, 'error')
    if (error !== undefined) {
      // Ollama reports failures mid-stream as {"error": "…"}: the text is never shown.
      throw providerError(
        /not found/i.test(error) ? 'invalid-request' : 'unknown',
        options.displayName,
        /not found/i.test(error) ? 'not-found' : undefined,
      )
    }
    const message = asRecord(record?.message)
    const text = stringField(message, 'content')
    if (text !== undefined && text !== '') yield { kind: 'text-delta', text }
    for (const call of arrayField(message, 'tool_calls')) {
      const fn = asRecord(asRecord(call)?.function)
      const name = stringField(fn, 'name')
      if (name === undefined) continue
      if (callCount >= 64) throw providerError('unknown', options.displayName, 'too-large')
      sawToolCall = true
      const index = callCount++
      yield {
        kind: 'tool-call',
        call: {
          id: stringField(asRecord(call), 'id')?.slice(0, 256) ?? `call_${String(index)}`,
          name: name.slice(0, 256),
          arguments: fn?.arguments ?? {},
        },
      }
    }
    if (record?.done !== true) return false
    const input = countField(record, 'prompt_eval_count')
    const output = countField(record, 'eval_count')
    if (input !== undefined || output !== undefined) {
      yield { kind: 'usage', usage: { inputTokens: input ?? 0, outputTokens: output ?? 0 } }
    }
    const reason = stringField(record, 'done_reason')
    yield {
      kind: 'done',
      reason: reason === 'length' ? 'length' : sawToolCall ? 'tool-calls' : 'stop',
    }
    return true
  }
  for await (const chunk of chunks) {
    for (const value of parser.push(chunk)) {
      if (yield* handle(value)) return
    }
  }
  for (const value of parser.end()) {
    if (yield* handle(value)) return
  }
  yield errorEvent('unavailable', options.displayName, 'cut-off')
}

/** The JSON body of a streaming `/api/chat` request. */
export function ollamaRequestBody(request: ChatRequest, boundary: string): Record<string, unknown> {
  const conversation = prepareConversation(request.messages, boundary)
  const messages: Record<string, unknown>[] = []
  if (conversation.system !== null) messages.push({ role: 'system', content: conversation.system })
  for (const message of conversation.messages) {
    const images = message.parts.flatMap((part) => (part.kind === 'image' ? [part.data] : []))
    messages.push({
      role: message.role,
      content: textOf(message.parts),
      ...(images.length > 0 && { images }),
      ...(message.role === 'assistant' &&
        message.toolCalls.length > 0 && {
          tool_calls: message.toolCalls.map((call) => ({
            function: { name: call.name, arguments: call.arguments ?? {} },
          })),
        }),
    })
  }
  const options = {
    ...(request.temperature !== undefined && { temperature: request.temperature }),
    ...(request.maxOutputTokens !== undefined && { num_predict: request.maxOutputTokens }),
  }
  return {
    model: request.model,
    messages,
    stream: true,
    ...(Object.keys(options).length > 0 && { options }),
    ...(request.tools !== undefined &&
      request.tools.length > 0 && {
        tools: request.tools.map((tool) => ({
          type: 'function',
          function: { name: tool.name, description: tool.description, parameters: tool.parameters },
        })),
      }),
  }
}
