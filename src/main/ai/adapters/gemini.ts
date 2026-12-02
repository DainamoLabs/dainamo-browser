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
  type AdapterOptions,
} from './adapter-common'

/** Gemini model ids as they go in the request path (`gemini-2.5-flash`, `gemma-3-27b-it`). */
const GEMINI_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/** Finish reasons that mean the answer was withheld or cut for safety or policy. */
const BLOCKED = new Set([
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'LANGUAGE',
  'IMAGE_SAFETY',
])

/**
 * The Gemini API (D-111): `POST {base}/models/{model}:streamGenerateContent?alt=sse` answers
 * with Server-Sent Events, each a `GenerateContentResponse` (`candidates[].content.parts`,
 * `finishReason`, `usageMetadata`); `GET {base}/models` lists models with their supported
 * methods and limits. The key goes in the `x-goog-api-key` header, never in the URL.
 */
export function createGeminiProvider(options: AdapterOptions): ModelProvider {
  const http = httpFor(options, refineGeminiError)
  const limits = options.memory.limits

  const headers = async (): Promise<Record<string, string>> => ({
    'x-goog-api-key': await requiredKey(options),
  })

  return {
    id: options.id,
    displayName: options.displayName,
    location: options.location,
    listModels: (chatOptions) =>
      listWith(options, http, chatOptions, async (signal) => {
        const body = await requestJson(
          http,
          `${options.baseUrl}/models?pageSize=1000`,
          { method: 'GET', headers: { ...(await headers()), accept: 'application/json' } },
          signal,
        )
        const entries = arrayField(asRecord(body), 'models').flatMap((entry) => {
          const record = asRecord(entry)
          const methods = arrayField(record, 'supportedGenerationMethods')
          const name = stringField(record, 'name')
          if (!methods.includes('generateContent') || name === undefined) return []
          const id = name.startsWith('models/') ? name.slice('models/'.length) : name
          if (!GEMINI_MODEL_ID.test(id)) return []
          remember(limits, id, {
            contextWindow: countField(record, 'inputTokenLimit') ?? null,
            maxOutputTokens: countField(record, 'outputTokenLimit') ?? null,
          })
          return [{ id, displayName: stringField(record, 'displayName') }]
        })
        return modelInfos(options.id, entries)
      }),
    capabilities: (model): Promise<ModelCapabilities> =>
      Promise.resolve({ ...DEFAULT_CAPABILITIES, tools: true, vision: true, ...limits.get(model) }),
    chat: (request, chatOptions) =>
      chatStream(options, http, request, chatOptions, async function* (signal) {
        if (!GEMINI_MODEL_ID.test(request.model)) {
          throw providerError('invalid-request', options.displayName, 'not-found')
        }
        yield* streamChat(options, http, request, signal, await headers())
      }),
  }
}

async function* streamChat(
  options: AdapterOptions,
  http: ProviderHttp,
  request: ChatRequest,
  signal: AbortSignal,
  headers: Record<string, string>,
): AsyncGenerator<ChatEvent> {
  const body = JSON.stringify(geminiRequestBody(request, options.boundary()))
  const parser = new SseParser(STREAM_BOUNDS)
  let finish: string | null = null
  let usage: { inputTokens: number; outputTokens: number } | null = null
  let calls = 0
  const chunks = requestStream(
    http,
    `${options.baseUrl}/models/${request.model}:streamGenerateContent?alt=sse`,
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
      if (record?.error !== undefined) throw providerError('unknown', options.displayName)
      if (stringField(asRecord(record?.promptFeedback), 'blockReason') !== undefined) {
        throw providerError('unknown', options.displayName, 'blocked')
      }
      const metadata = asRecord(record?.usageMetadata)
      const input = countField(metadata, 'promptTokenCount')
      const output = countField(metadata, 'candidatesTokenCount')
      if (input !== undefined || output !== undefined) {
        // Each chunk's metadata counts the response so far.
        usage = { inputTokens: input ?? 0, outputTokens: output ?? 0 }
      }
      const candidate = asRecord(arrayField(record, 'candidates')[0])
      for (const part of arrayField(asRecord(candidate?.content), 'parts')) {
        const partRecord = asRecord(part)
        // Thought summaries are not part of the answer.
        if (partRecord?.thought === true) continue
        const text = stringField(partRecord, 'text')
        if (text !== undefined && text !== '') yield { kind: 'text-delta', text }
        const fn = asRecord(partRecord?.functionCall)
        const name = stringField(fn, 'name')
        if (name !== undefined) {
          if (calls >= 64) throw providerError('unknown', options.displayName, 'too-large')
          yield {
            kind: 'tool-call',
            call: {
              id: (stringField(fn, 'id') ?? `call_${String(calls)}`).slice(0, 256),
              name: name.slice(0, 256),
              arguments: fn?.args ?? {},
            },
          }
          calls += 1
        }
      }
      finish = stringField(candidate, 'finishReason') ?? finish
    }
  }
  parser.end()
  if (finish === null) {
    yield errorEvent('unavailable', options.displayName, 'cut-off')
    return
  }
  if (BLOCKED.has(finish)) {
    yield errorEvent('unknown', options.displayName, 'blocked')
    return
  }
  if (usage !== null) yield { kind: 'usage', usage }
  if (finish === 'MAX_TOKENS') yield { kind: 'done', reason: 'length' }
  else if (finish === 'STOP') yield { kind: 'done', reason: calls > 0 ? 'tool-calls' : 'stop' }
  else yield errorEvent('unknown', options.displayName)
}

/** The JSON body of a `streamGenerateContent` request. */
export function geminiRequestBody(request: ChatRequest, boundary: string): Record<string, unknown> {
  const conversation = prepareConversation(request.messages, boundary)
  // Function responses name their function; the conversation knows it by the call's id.
  const callNames = new Map<string, string>()
  const contents: { role: 'user' | 'model'; parts: Record<string, unknown>[] }[] = []
  const add = (role: 'user' | 'model', parts: Record<string, unknown>[]) => {
    if (parts.length === 0) return
    const last = contents.at(-1)
    if (last?.role === role) last.parts.push(...parts)
    else contents.push({ role, parts })
  }
  for (const message of conversation.messages) {
    switch (message.role) {
      case 'user':
        add('user', partsOf(message.parts))
        break
      case 'assistant':
        for (const call of message.toolCalls) callNames.set(call.id, call.name)
        add('model', [
          ...partsOf(message.parts),
          ...message.toolCalls.map((call) => ({
            functionCall: { name: call.name, args: asRecord(call.arguments) ?? {} },
          })),
        ])
        break
      case 'tool':
        add('user', [
          {
            functionResponse: {
              name: callNames.get(message.toolCallId) ?? message.toolCallId,
              response: {
                result: message.parts
                  .flatMap((part) => (part.kind === 'text' ? [part.text] : []))
                  .join('\n\n'),
              },
            },
          },
        ])
        break
    }
  }
  const generationConfig = {
    ...(request.temperature !== undefined && { temperature: request.temperature }),
    ...(request.maxOutputTokens !== undefined && { maxOutputTokens: request.maxOutputTokens }),
  }
  return {
    contents,
    ...(conversation.system !== null && {
      systemInstruction: { parts: [{ text: conversation.system }] },
    }),
    ...(Object.keys(generationConfig).length > 0 && { generationConfig }),
    ...(request.tools !== undefined &&
      request.tools.length > 0 && {
        tools: [
          {
            functionDeclarations: request.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            })),
          },
        ],
      }),
  }
}

function partsOf(parts: readonly PreparedPart[]): Record<string, unknown>[] {
  return parts.flatMap((part): Record<string, unknown>[] => {
    if (part.kind === 'text') return part.text === '' ? [] : [{ text: part.text }]
    return [{ inlineData: { mimeType: part.mimeType, data: part.data } }]
  })
}

/** Google API error bodies (`{"error": {"code", "status", "details": [{"reason"}]}}`). */
export const refineGeminiError: NonNullable<ProviderHttp['refineError']> = (status, body) => {
  const error = asRecord(asRecord(body)?.error)
  const state = stringField(error, 'status') ?? ''
  const reasons = arrayField(error, 'details').map((detail) =>
    stringField(asRecord(detail), 'reason'),
  )
  if (reasons.includes('API_KEY_INVALID') || state === 'UNAUTHENTICATED') {
    return { code: 'unauthorized', detail: 'refused-key' }
  }
  if (state === 'PERMISSION_DENIED') return { code: 'unauthorized' }
  if (state === 'RESOURCE_EXHAUSTED' || status === 429) return { code: 'rate-limited' }
  const message = stringField(error, 'message') ?? ''
  if (status === 400 && /token count|exceeds the maximum|too long/i.test(message)) {
    return { code: 'context-too-long' }
  }
  return null
}
