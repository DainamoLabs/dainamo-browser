import type {
  ChatErrorCode,
  ChatEvent,
  ChatOptions,
  ChatRequest,
  ModelCapabilities,
  ModelInfo,
  ModelProvider,
  ProviderLocation,
} from '@core/ai/types'

/**
 * A deterministic `ModelProvider` for tests (unit tests, and e2e tests of unpackaged builds
 * through `DAINAMO_E2E_FAKE_MODELS`, D-119). It sends nothing anywhere: each answer is a
 * script of steps chosen from the request.
 */
export type FakeStep =
  /** A text delta, after `delayMs`. */
  | { readonly text: string; readonly delayMs?: number }
  /** An `error` event (the stream's last). */
  | { readonly error: ChatErrorCode; readonly message?: string; readonly delayMs?: number }
  /** Throws a `TypeError` like `fetch` does when a server cannot be reached. */
  | { readonly throws: string; readonly delayMs?: number }
  /** Waits until the request is cancelled. */
  | { readonly hang: true }
  /** A `done` event (otherwise one with reason `stop` follows the last step). */
  | { readonly done: 'stop' | 'length'; readonly delayMs?: number }
  /** Ends the stream without a last event (a misbehaving adapter). */
  | { readonly end: true }

export interface FakeModel {
  readonly id: string
  readonly displayName: string
}

export interface FakeProviderOptions {
  readonly id: string
  readonly displayName: string
  readonly location: ProviderLocation
  readonly models: readonly FakeModel[]
  readonly respond: (request: ChatRequest) => readonly FakeStep[]
  /** Makes `listModels` fail (e.g. a provider that is down). */
  readonly listFails?: boolean
}

export interface FakeProvider extends ModelProvider {
  /** Every chat request received, in order. */
  readonly requests: readonly ChatRequest[]
  /** Requests whose stream is still running. */
  readonly active: () => number
  /** How many times `listModels` ran. */
  readonly listCalls: () => number
}

const CAPABILITIES: ModelCapabilities = {
  streaming: true,
  tools: false,
  vision: false,
  contextWindow: 8192,
  maxOutputTokens: 2048,
}

/** Resolves true after `ms`, or false as soon as `signal` aborts. */
function wait(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function untilAborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    signal.addEventListener(
      'abort',
      () => {
        resolve()
      },
      { once: true },
    )
  })
}

const CANCELLED: ChatEvent = { kind: 'error', code: 'cancelled', message: 'Cancelled.' }

export function createFakeProvider(options: FakeProviderOptions): FakeProvider {
  const requests: ChatRequest[] = []
  let active = 0
  let listCalls = 0

  async function* stream(request: ChatRequest, { signal }: ChatOptions): AsyncGenerator<ChatEvent> {
    for (const step of options.respond(request)) {
      if ('hang' in step) {
        await untilAborted(signal)
        yield CANCELLED
        return
      }
      const delayMs = 'delayMs' in step ? (step.delayMs ?? 0) : 0
      if (delayMs > 0 && !(await wait(delayMs, signal))) {
        yield CANCELLED
        return
      }
      if (signal.aborted) {
        yield CANCELLED
        return
      }
      if ('throws' in step) throw new TypeError(step.throws)
      if ('error' in step) {
        yield {
          kind: 'error',
          code: step.error,
          message: step.message ?? `The fake provider failed (${step.error}).`,
        }
        return
      }
      if ('done' in step) {
        yield { kind: 'done', reason: step.done }
        return
      }
      if ('end' in step) return
      yield { kind: 'text-delta', text: step.text }
    }
    yield { kind: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { kind: 'done', reason: 'stop' }
  }

  return {
    id: options.id,
    displayName: options.displayName,
    location: options.location,
    requests,
    active: () => active,
    listCalls: () => listCalls,
    listModels: async (): Promise<readonly ModelInfo[]> => {
      listCalls += 1
      await Promise.resolve()
      if (options.listFails === true) throw new TypeError('fetch failed')
      return options.models.map((model) => ({ ...model, providerId: options.id }))
    },
    capabilities: () => Promise.resolve(CAPABILITIES),
    chat(request, chatOptions) {
      requests.push(request)
      active += 1
      const inner = stream(request, chatOptions)
      return (async function* counted() {
        try {
          yield* inner
        } finally {
          active -= 1
        }
      })()
    },
  }
}

/** The newest question in a request: the last text part of its last user message. */
export function lastUserText(request: ChatRequest): string {
  const last = request.messages.findLast((message) => message.role === 'user')
  if (last === undefined) return ''
  // The newest question is the last text part (an unanswered one before it is merged in).
  const texts = last.content.filter((part) => part.kind === 'text')
  return texts.at(-1)?.text ?? ''
}

/** `text` as deltas of `size` characters, `delayMs` apart. */
export function chunked(text: string, size = 12, delayMs = 5): FakeStep[] {
  const steps: FakeStep[] = []
  for (let index = 0; index < text.length; index += size) {
    steps.push({ text: text.slice(index, index + size), delayMs })
  }
  return steps
}

const FAKE_ERROR_CODES: readonly ChatErrorCode[] = [
  'unavailable',
  'unauthorized',
  'rate-limited',
  'context-too-long',
  'invalid-request',
  'unknown',
]

/**
 * The e2e tests' script, chosen by the last user message:
 * - `/echo <text>`: answers `<text>` exactly (Markdown tests);
 * - `/slow`: a long answer, one word every 40 ms (Stop tests);
 * - `/hang`: no answer until cancelled;
 * - `/error <code>`: a few words, then that `ChatErrorCode`;
 * - `/network`: fails like an unreachable server;
 * - `/burst <n>`: `n` one-character deltas at once (IPC coalescing);
 * - anything else: `<model> heard: <text>`.
 */
export function scriptFromMessage(request: ChatRequest): FakeStep[] {
  const text = lastUserText(request)
  if (text.startsWith('/echo ')) return chunked(text.slice('/echo '.length))
  if (text === '/slow') {
    return Array.from({ length: 1500 }, (_, index) => ({ text: `word${index} `, delayMs: 40 }))
  }
  if (text === '/hang') return [{ hang: true }]
  if (text.startsWith('/error ')) {
    const code = text.slice('/error '.length).trim()
    const known = FAKE_ERROR_CODES.find((candidate) => candidate === code) ?? 'unknown'
    return [{ text: 'Partial answer ', delayMs: 5 }, { error: known }]
  }
  if (text === '/network') return [{ throws: 'fetch failed' }]
  if (text.startsWith('/burst ')) {
    const count = Math.min(Number(text.slice('/burst '.length)) || 0, 20_000)
    return Array.from({ length: count }, () => ({ text: 'x' }))
  }
  return chunked(`${request.model} heard: ${text}`)
}
