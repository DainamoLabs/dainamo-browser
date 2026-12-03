import { ModelProviderError } from '@core/ai/chat-stream'
import { PublicPlainHttpError } from './plain-http-guard'
import type { ChatErrorCode } from '@core/ai/types'
import type { Logger } from '../logging'
import { codeOfStatus, providerError, type ProviderErrorDetail } from './provider-errors'

/**
 * HTTP for model providers (D-111, D-112): every request goes through `fetch` of the
 * providers' own in-memory session (never the browsing session), with redirects refused, no
 * cookies or other credentials, no cache, and bounds on time and size. Failures become
 * `ModelProviderError`s with user-safe messages; logs carry the provider id, the status and
 * the code, never a body, a header value or a key.
 */

/** What the transport needs of `fetch` (Electron's `session.fetch` of the providers' partition). */
export type ProviderFetch = (url: string, init: ProviderRequestInit) => Promise<Response>

export interface ProviderRequestInit {
  readonly method: 'GET' | 'POST'
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string
  readonly signal: AbortSignal
  readonly redirect: 'error'
  readonly credentials: 'omit'
  readonly cache: 'no-store'
}

export interface HttpLimits {
  /** Until the response headers arrive (a local model may first have to load). */
  readonly headersTimeoutMs: number
  /** Longest pause between two chunks of the body. */
  readonly idleTimeoutMs: number
  /** The whole request, body included. */
  readonly totalTimeoutMs: number
  /** Body bytes at most. */
  readonly maxBytes: number
}

/** Model lists and connection tests. */
export const LIST_LIMITS: HttpLimits = {
  headersTimeoutMs: 20_000,
  idleTimeoutMs: 20_000,
  totalTimeoutMs: 30_000,
  maxBytes: 8 * 1024 * 1024,
}

/** Chat responses (D-111): long answers from slow local models fit; a runaway stream does not. */
export const STREAM_LIMITS: HttpLimits = {
  headersTimeoutMs: 120_000,
  idleTimeoutMs: 120_000,
  totalTimeoutMs: 15 * 60_000,
  maxBytes: 32 * 1024 * 1024,
}

/** Bytes of an error response read to classify it (never logged; see `refineError`). */
const MAX_ERROR_BODY_BYTES = 64 * 1024

/** Request bodies at most (a conversation with page text; images are base64). */
export const MAX_REQUEST_BODY_LENGTH = 24 * 1024 * 1024

export interface ProviderHttp {
  readonly fetch: ProviderFetch
  /** The provider's display name, for messages. */
  readonly name: string
  /** For logs: the provider's id and kind (never its URL or key). */
  readonly logContext: { readonly providerId: string; readonly kind: string }
  readonly log: Pick<Logger, 'warn' | 'info'>
  /**
   * Refines an error response's code from its parsed JSON body (e.g. a context-length code
   * in a 400), or from its text when it is a short `text/plain` body (`plain`, else null).
   * The transport never shows or logs a body. An adapter may keep a field of it to show,
   * after cleaning it as untrusted text: LLM Hub's `detail` (`hubErrorDetail`, D-131).
   */
  readonly refineError?: (
    status: number,
    body: unknown,
    plain: string | null,
  ) => { readonly code: ChatErrorCode; readonly detail?: ProviderErrorDetail } | null
}

export interface RequestSpec {
  readonly method: 'GET' | 'POST'
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string
}

/** One request in flight: its response, and the reading of its body under the limits. */
class Exchange {
  private readonly timeout = new AbortController()
  private timedOut = false
  private totalTimer: ReturnType<typeof setTimeout> | undefined
  readonly signal: AbortSignal

  constructor(
    private readonly http: ProviderHttp,
    private readonly userSignal: AbortSignal,
    private readonly limits: HttpLimits,
  ) {
    this.signal = AbortSignal.any([userSignal, this.timeout.signal])
    this.totalTimer = setTimeout(this.expire, limits.totalTimeoutMs)
  }

  private readonly expire = () => {
    this.timedOut = true
    this.timeout.abort()
  }

  /** The error for a failure now: cancelled, timed out, or `otherwise`. */
  failure(otherwise: () => ModelProviderError): ModelProviderError {
    if (this.userSignal.aborted) return providerError('cancelled', this.http.name)
    if (this.timedOut) return providerError('unavailable', this.http.name, 'timeout')
    return otherwise()
  }

  /** Waits for `promise`, at most `ms`, and gives up at once when the exchange is aborted. */
  async within<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            this.expire()
            reject(new Error('timed out'))
          }, ms)
          onAbort = () => {
            reject(new Error('aborted'))
          }
          if (this.signal.aborted) onAbort()
          else this.signal.addEventListener('abort', onAbort, { once: true })
        }),
      ])
    } finally {
      clearTimeout(timer)
      if (onAbort !== undefined) this.signal.removeEventListener('abort', onAbort)
    }
  }

  async send(url: string, spec: RequestSpec): Promise<Response> {
    if (spec.body !== undefined && spec.body.length > MAX_REQUEST_BODY_LENGTH) {
      throw providerError('context-too-long', this.http.name)
    }
    let response: Response
    try {
      response = await this.within(
        this.http.fetch(url, {
          method: spec.method,
          headers: spec.headers,
          ...(spec.body !== undefined && { body: spec.body }),
          signal: this.signal,
          redirect: 'error',
          credentials: 'omit',
          cache: 'no-store',
        }),
        this.limits.headersTimeoutMs,
      )
    } catch (error) {
      throw this.failure(() => this.networkError(error))
    }
    if (response.status === 200) return response
    const { body, plain } = await this.readErrorBody(response)
    const refined = this.http.refineError?.(response.status, body, plain) ?? null
    const { code, detail } = refined ?? codeOfStatus(response.status)
    this.http.log.warn('model provider answered with an error', {
      ...this.http.logContext,
      status: response.status,
      code,
    })
    throw providerError(code, this.http.name, detail)
  }

  private networkError(error: unknown): ModelProviderError {
    const text =
      error instanceof Error ? `${error.name} ${error.message} ${String(error.cause)}` : ''
    const detail: ProviderErrorDetail | undefined =
      error instanceof PublicPlainHttpError
        ? 'public-http'
        : /CERT|SSL|certificate/i.test(text)
          ? 'certificate'
          : /redirect/i.test(text)
            ? 'redirect'
            : undefined
    this.http.log.warn('could not reach a model provider', {
      ...this.http.logContext,
      // Electron's net errors name the failure (`net::ERR_CONNECTION_REFUSED`); the logger
      // scrubs any URL in them to its origin and path.
      error: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
      ...(detail !== undefined && { detail }),
    })
    return providerError('unavailable', this.http.name, detail)
  }

  /**
   * An error response's body as JSON, if it is small and JSON (else null), and as text if it
   * is small `text/plain` (else null).
   */
  private async readErrorBody(
    response: Response,
  ): Promise<{ readonly body: unknown; readonly plain: string | null }> {
    const type = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
    let text = ''
    let read = false
    const plainText = () => (read && type === 'text/plain' ? text : null)
    try {
      for await (const chunk of this.text(response, MAX_ERROR_BODY_BYTES, false)) text += chunk
      read = true
      return { body: JSON.parse(text) as unknown, plain: plainText() }
    } catch (error) {
      if (this.userSignal.aborted) throw providerError('cancelled', this.http.name)
      // Not JSON, too long or cut off: the status alone decides.
      if (!(error instanceof SyntaxError) && !(error instanceof ModelProviderError)) {
        this.http.log.info('could not read a model provider error body', {
          ...this.http.logContext,
          status: response.status,
        })
      }
      return { body: null, plain: plainText() }
    }
  }

  /**
   * The body as text chunks (UTF-8, invalid bytes replaced), under the limits; with
   * `failOnLimit` false, the body is cut at `maxBytes` instead of failing.
   */
  async *text(response: Response, maxBytes: number, failOnLimit = true): AsyncGenerator<string> {
    const body = response.body
    if (body === null) throw providerError('unknown', this.http.name, 'malformed')
    const reader = body.getReader()
    const decoder = new TextDecoder('utf-8')
    let total = 0
    try {
      for (;;) {
        let result: { readonly done: boolean; readonly value?: unknown }
        try {
          result = (await this.within(reader.read(), this.limits.idleTimeoutMs)) as {
            done: boolean
            value?: unknown
          }
        } catch (error) {
          throw this.failure(() => this.networkError(error))
        }
        if (result.done) break
        const value = result.value
        if (!(value instanceof Uint8Array))
          throw providerError('unknown', this.http.name, 'malformed')
        total += value.byteLength
        if (total > maxBytes) {
          if (!failOnLimit) break
          throw providerError('unknown', this.http.name, 'too-large')
        }
        const text = decoder.decode(value, { stream: true })
        if (text !== '') yield text
      }
      const tail = decoder.decode()
      if (tail !== '') yield tail
    } finally {
      // Stops the request if it is still running (cancelled, a limit, or the reader left early).
      reader.cancel().catch((error: unknown) => {
        this.http.log.info('cancelling a model provider response failed', {
          ...this.http.logContext,
          error: error instanceof Error ? error.name : 'unknown',
        })
      })
    }
  }

  close(): void {
    clearTimeout(this.totalTimer)
    this.totalTimer = undefined
    // Aborting after the end is harmless; before it, it stops the request.
    this.timeout.abort()
  }
}

/** A GET or POST whose answer is one JSON value (model lists). */
export async function requestJson(
  http: ProviderHttp,
  url: string,
  spec: RequestSpec,
  signal: AbortSignal,
  limits: HttpLimits = LIST_LIMITS,
): Promise<unknown> {
  const exchange = new Exchange(http, signal, limits)
  try {
    const response = await exchange.send(url, spec)
    let text = ''
    for await (const chunk of exchange.text(response, limits.maxBytes)) text += chunk
    try {
      return JSON.parse(text) as unknown
    } catch (error) {
      if (error instanceof SyntaxError) throw providerError('unknown', http.name, 'malformed')
      throw error
    }
  } finally {
    exchange.close()
  }
}

/** A streaming request: yields the body as text chunks as they arrive. */
export async function* requestStream(
  http: ProviderHttp,
  url: string,
  spec: RequestSpec,
  signal: AbortSignal,
  limits: HttpLimits = STREAM_LIMITS,
): AsyncGenerator<string, void, undefined> {
  const exchange = new Exchange(http, signal, limits)
  try {
    const response = await exchange.send(url, spec)
    yield* exchange.text(response, limits.maxBytes)
  } finally {
    exchange.close()
  }
}

/** Converts anything thrown inside an adapter into a user-safe provider error. */
export function asProviderError(
  error: unknown,
  http: ProviderHttp,
  signal: AbortSignal,
): ModelProviderError {
  if (signal.aborted) return providerError('cancelled', http.name)
  if (error instanceof ModelProviderError) return error
  http.log.warn('a model provider response could not be read', {
    ...http.logContext,
    error: error instanceof Error ? error.name : 'unknown',
  })
  return providerError('unknown', http.name, 'malformed')
}
