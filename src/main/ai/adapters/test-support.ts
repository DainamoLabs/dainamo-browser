import type { ChatEvent } from '@core/ai/types'
import { PROVIDER_PRESETS, type ProviderKind } from '@shared/ai-providers'
import type { ProviderFetch, ProviderRequestInit } from '../provider-http'
import { createAdapterMemory, type AdapterOptions } from './adapter-common'

/** Test support for the adapters (not part of the app): fake fetch, streams and options. */

export const TEST_KEY = 'sk-test-0123456789abcdefWXYZ'
export const TEST_BOUNDARY = '0123456789abcdef0123456789abcdef'

export interface RecordedRequest {
  readonly url: string
  readonly init: ProviderRequestInit
  readonly body: unknown
}

export interface BodyOptions {
  /** Keep the stream open after the chunks (until cancelled). */
  readonly hang?: boolean
  readonly onCancel?: () => void
}

/** A response body that delivers `chunks` one by one, as a server would. */
export function streamBody(chunks: readonly string[], options: BodyOptions = {}) {
  const encoder = new TextEncoder()
  let index = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      await Promise.resolve()
      const chunk = chunks[index]
      index += 1
      if (chunk !== undefined) controller.enqueue(encoder.encode(chunk))
      else if (options.hang !== true) controller.close()
      else await new Promise<never>(() => undefined)
    },
    cancel() {
      options.onCancel?.()
    },
  })
}

export function respond(
  status: number,
  chunks: string | readonly string[],
  options: BodyOptions = {},
): Response {
  return new Response(streamBody(typeof chunks === 'string' ? [chunks] : chunks, options), {
    status,
  })
}

export type FakeFetch = ProviderFetch & { readonly requests: RecordedRequest[] }

export function fakeFetch(
  handler: (url: string, init: ProviderRequestInit) => Response | Promise<Response>,
): FakeFetch {
  const requests: RecordedRequest[] = []
  const fetch = (url: string, init: ProviderRequestInit) => {
    requests.push({
      url,
      init,
      body: init.body === undefined ? undefined : (JSON.parse(init.body) as unknown),
    })
    return Promise.resolve(handler(url, init))
  }
  return Object.assign(fetch, { requests })
}

export interface LogEntry {
  readonly level: 'info' | 'warn'
  readonly message: string
  readonly context: unknown
}

export function recordingLog() {
  const entries: LogEntry[] = []
  return {
    entries,
    info: (message: string, context?: unknown) => {
      entries.push({ level: 'info', message, context })
    },
    warn: (message: string, context?: unknown) => {
      entries.push({ level: 'warn', message, context })
    },
  }
}

export function testAdapterOptions(
  kind: ProviderKind,
  fetch: ProviderFetch,
  overrides: Partial<AdapterOptions> = {},
): AdapterOptions {
  const preset = PROVIDER_PRESETS[kind]
  return {
    id: `${kind}-0123456789ab`,
    kind,
    displayName: preset.label,
    location: preset.baseUrlEditable ? 'local' : 'remote',
    baseUrl: preset.defaultBaseUrl === '' ? 'http://127.0.0.1:9000/v1' : preset.defaultBaseUrl,
    fetch,
    apiKey: () => Promise.resolve(preset.apiKey === 'none' ? null : TEST_KEY),
    boundary: () => TEST_BOUNDARY,
    log: recordingLog(),
    lifetime: new AbortController().signal,
    memory: createAdapterMemory(),
    ...overrides,
  }
}

export async function collect(events: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const all: ChatEvent[] = []
  for await (const event of events) all.push(event)
  return all
}

/** `text` cut into pieces of `size` characters (to test parsers across chunk boundaries). */
export function chunked(text: string, size: number): string[] {
  const chunks: string[] = []
  for (let index = 0; index < text.length; index += size)
    chunks.push(text.slice(index, index + size))
  return chunks
}

export const sse = (events: readonly unknown[], terminator = ''): string =>
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + terminator

export const namedSse = (events: readonly (readonly [string, unknown])[]): string =>
  events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('')

export const ndjson = (values: readonly unknown[]): string =>
  values.map((value) => `${JSON.stringify(value)}\n`).join('')
