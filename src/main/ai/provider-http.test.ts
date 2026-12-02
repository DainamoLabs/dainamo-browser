import { describe, expect, it, vi } from 'vitest'
import { fakeFetch, recordingLog, respond, TEST_KEY } from './adapters/test-support'
import { PublicPlainHttpError } from './plain-http-guard'
import { requestJson, requestStream, type HttpLimits, type ProviderHttp } from './provider-http'

const LIMITS: HttpLimits = {
  headersTimeoutMs: 1000,
  idleTimeoutMs: 1000,
  totalTimeoutMs: 5000,
  maxBytes: 1024,
}

function http(fetch: ProviderHttp['fetch']) {
  const log = recordingLog()
  return {
    log,
    http: { fetch, name: 'Box', logContext: { providerId: 'p', kind: 'ollama' }, log },
  }
}

const signal = () => new AbortController().signal
const spec = { method: 'GET' as const, headers: { authorization: `Bearer ${TEST_KEY}` } }

async function drain(stream: AsyncIterable<string>) {
  let text = ''
  for await (const chunk of stream) text += chunk
  return text
}

describe('provider transport (D-112)', () => {
  it('reads JSON within the limits, with no redirects, credentials or cache', async () => {
    const fetch = fakeFetch(() => respond(200, ['{"a":', '1}']))
    const { http: transport } = http(fetch)
    expect(await requestJson(transport, 'http://127.0.0.1:1/x', spec, signal(), LIMITS)).toEqual({
      a: 1,
    })
    expect(fetch.requests[0]?.init).toMatchObject({
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    })
  })

  it('refuses a body over the limit and stops reading it', async () => {
    let cancelled = false
    const fetch = fakeFetch(() =>
      respond(200, ['x'.repeat(600), 'x'.repeat(600)], {
        hang: true,
        onCancel: () => {
          cancelled = true
        },
      }),
    )
    await expect(
      drain(requestStream(http(fetch).http, 'http://127.0.0.1:1', spec, signal(), LIMITS)),
    ).rejects.toMatchObject({
      code: 'unknown',
      message: expect.stringContaining('more data') as string,
    })
    await Promise.resolve()
    expect(cancelled).toBe(true)
  })

  it('times out a server that never answers, or stalls mid-body', async () => {
    vi.useFakeTimers()
    try {
      const never = fakeFetch(() => new Promise<Response>(() => undefined))
      const pending = requestJson(http(never).http, 'http://127.0.0.1:1', spec, signal(), LIMITS)
      const assertion = expect(pending).rejects.toMatchObject({
        code: 'unavailable',
        message: expect.stringContaining('too long') as string,
      })
      await vi.advanceTimersByTimeAsync(1001)
      await assertion
      expect(never.requests[0]?.init.signal.aborted).toBe(true)

      const stalls = fakeFetch(() => respond(200, ['{"a"'], { hang: true }))
      const stalled = requestJson(http(stalls).http, 'http://127.0.0.1:1', spec, signal(), LIMITS)
      const stalledAssertion = expect(stalled).rejects.toMatchObject({ code: 'unavailable' })
      await vi.advanceTimersByTimeAsync(1001)
      await stalledAssertion
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    [
      new TypeError('fetch failed', { cause: new Error('redirect mode is set to error') }),
      'redirect',
    ],
    [new Error('net::ERR_CERT_AUTHORITY_INVALID'), 'certificate'],
    [new PublicPlainHttpError(), 'https address'],
    [new Error('net::ERR_CONNECTION_REFUSED'), "Couldn't reach"],
  ])('explains a network failure (%s) without details from the server', async (error, text) => {
    const fetch = fakeFetch(() => Promise.reject(error))
    const { http: transport, log } = http(fetch)
    await expect(
      requestJson(transport, 'http://127.0.0.1:1', spec, signal(), LIMITS),
    ).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringContaining(text) as string,
    })
    expect(JSON.stringify(log.entries)).not.toContain(TEST_KEY)
  })

  it('treats a redirect response as a failure, never following it', async () => {
    const fetch = fakeFetch(() => respond(302, ''))
    await expect(
      requestJson(http(fetch).http, 'http://127.0.0.1:1', spec, signal(), LIMITS),
    ).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringContaining('redirect') as string,
    })
  })

  it('reports cancellation as such', async () => {
    const controller = new AbortController()
    const fetch = fakeFetch(() => new Promise<Response>(() => undefined))
    const pending = requestJson(
      http(fetch).http,
      'http://127.0.0.1:1',
      spec,
      controller.signal,
      LIMITS,
    )
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
  })

  it('refuses to send an oversized request body', async () => {
    const fetch = fakeFetch(() => respond(200, '{}'))
    await expect(
      requestJson(
        http(fetch).http,
        'http://127.0.0.1:1',
        { method: 'POST', headers: {}, body: 'x'.repeat(25 * 1024 * 1024) },
        signal(),
        LIMITS,
      ),
    ).rejects.toMatchObject({ code: 'context-too-long' })
    expect(fetch.requests).toHaveLength(0)
  })
})
