import { describe, expect, it, vi } from 'vitest'
import { createAdapter } from '../adapters'
import {
  collect,
  fakeFetch,
  respond,
  sse,
  testAdapterOptions,
  TEST_BOUNDARY,
} from '../adapters/test-support'
import type { ProviderRequestInit } from '../provider-http'
import { isLlmHubProvider, type LlmHubProvider } from './llmhub-adapter'
import { serverStatus } from './test-support'

const BASE = 'http://127.0.0.1:8005'
const ID = '3f2b9a1c-7d4e-4b8a-9c1d-2e3f4a5b6c7d'

const hubOf = (fetch: ReturnType<typeof fakeFetch>): LlmHubProvider => {
  const adapter = createAdapter(testAdapterOptions('llmhub', fetch, { displayName: 'My Hub' }))
  if (!isLlmHubProvider(adapter)) throw new Error('not a hub')
  return adapter
}

const chunk = (content: string, finish: string | null = null) => ({
  choices: [{ index: 0, delta: { content }, finish_reason: finish }],
})

const signal = () => new AbortController().signal

describe('LLM Hub adapter (P2-5, D-130)', () => {
  it('lists its configs as models: id the config id, name the config name', async () => {
    const fetch = fakeFetch(() =>
      respond(
        200,
        JSON.stringify([
          serverStatus(ID, 'Qwen 7B', { running: true, health: 'healthy' }),
          serverStatus('b-2', 'Llama 3', { running: false }),
        ]),
      ),
    )
    const models = await hubOf(fetch).listModels({ signal: signal() })
    expect(models).toEqual([
      { id: 'b-2', displayName: 'Llama 3', providerId: 'llmhub-0123456789ab' },
      { id: ID, displayName: 'Qwen 7B', providerId: 'llmhub-0123456789ab' },
    ])
    expect(fetch.requests[0]?.url).toBe(`${BASE}/api/configs`)
    expect(fetch.requests[0]?.init).toMatchObject({
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    })
    expect(fetch.requests[0]?.init.headers).not.toHaveProperty('authorization')
  })

  it("chats through the config's proxy without a model name, asking for usage", async () => {
    const fetch = fakeFetch(() =>
      respond(200, sse([chunk('Hello '), chunk('there', 'stop')], 'data: [DONE]\n\n')),
    )
    const events = await collect(
      hubOf(fetch).chat(
        {
          model: ID,
          messages: [{ role: 'user', content: [{ kind: 'text', text: 'Hi' }] }],
          maxOutputTokens: 64,
        },
        { signal: signal() },
      ),
    )
    expect(events).toEqual([
      { kind: 'text-delta', text: 'Hello ' },
      { kind: 'text-delta', text: 'there' },
      { kind: 'done', reason: 'stop' },
    ])
    const request = fetch.requests[0]
    expect(request?.url).toBe(`${BASE}/api/configs/${ID}/v1/chat/completions`)
    expect(request?.body).toMatchObject({
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 64,
    })
    expect(request?.body).not.toHaveProperty('model')
    expect(request?.init.headers).not.toHaveProperty('authorization')
    expect(TEST_BOUNDARY).toHaveLength(32)
  })

  it('never puts an id that could change the path into a URL', async () => {
    const fetch = fakeFetch(() => respond(200, '[]'))
    const hub = hubOf(fetch)
    const events = await collect(
      hub.chat(
        {
          model: '../settings',
          messages: [{ role: 'user', content: [{ kind: 'text', text: 'x' }] }],
        },
        { signal: signal() },
      ),
    )
    expect(events.at(-1)).toMatchObject({ kind: 'error', code: 'invalid-request' })
    expect(await hub.hub.config('a/b', signal())).toBeNull()
    expect(await hub.hub.control('..', 'start', signal())).toEqual({ outcome: 'missing' })
    expect(fetch.requests).toHaveLength(0)
  })

  it.each([
    ['stopped', serverStatus(ID, 'Qwen 7B'), /Qwen 7B isn't running in LLM Hub/],
    [
      'failed',
      serverStatus(ID, 'Qwen 7B', { failure_summary: 'oom', last_exit_code: 1 }),
      /Qwen 7B isn't running in LLM Hub/,
    ],
    [
      'loading',
      serverStatus(ID, 'Qwen 7B', { running: true, health: 'loading' }),
      /Qwen 7B is still loading/,
    ],
  ])('a chat to a %s config says so (and starts nothing)', async (_state, status, message) => {
    const fetch = fakeFetch((url) =>
      url.endsWith('/v1/chat/completions')
        ? respond(502, JSON.stringify({ detail: 'Connection refused to 127.0.0.1:8080' }))
        : respond(200, JSON.stringify(status)),
    )
    const events = await collect(
      hubOf(fetch).chat(
        { model: ID, messages: [{ role: 'user', content: [{ kind: 'text', text: 'Hi' }] }] },
        { signal: signal() },
      ),
    )
    expect(events).toEqual([
      { kind: 'error', code: 'unavailable', message: expect.stringMatching(message) as unknown },
    ])
    expect(fetch.requests.map((request) => `${request.init.method} ${request.url}`)).toEqual([
      `POST ${BASE}/api/configs/${ID}/v1/chat/completions`,
      `GET ${BASE}/api/configs/${ID}`,
    ])
  })

  it('a chat to a config the hub no longer has says so', async () => {
    const fetch = fakeFetch(() => respond(404, JSON.stringify({ detail: 'Config not found' })))
    const events = await collect(
      hubOf(fetch).chat(
        { model: ID, messages: [{ role: 'user', content: [{ kind: 'text', text: 'Hi' }] }] },
        { signal: signal() },
      ),
    )
    expect(events.at(-1)).toMatchObject({
      kind: 'error',
      message: expect.stringMatching(/no longer has/) as unknown,
    })
  })

  it('reads a config, and controls it with the user-safe outcomes', async () => {
    const answers: Record<string, () => Response> = {
      [`GET ${BASE}/api/configs/${ID}`]: () =>
        respond(
          200,
          JSON.stringify(serverStatus(ID, 'Qwen', { running: true, health: 'loading' })),
        ),
      [`POST ${BASE}/api/configs/${ID}/start`]: () =>
        respond(
          200,
          JSON.stringify(serverStatus(ID, 'Qwen', { running: true, health: 'loading' })),
        ),
      [`POST ${BASE}/api/configs/${ID}/stop`]: () =>
        respond(409, JSON.stringify({ detail: 'Model file does not exist: /home/me/m.gguf' })),
      [`POST ${BASE}/api/configs/${ID}/restart`]: () =>
        respond(404, JSON.stringify({ detail: 'Config not found' })),
    }
    const fetch = fakeFetch((url, init: ProviderRequestInit) => {
      const answer = answers[`${init.method} ${url}`]
      return answer === undefined ? respond(500, 'unexpected') : answer()
    })
    const { hub } = hubOf(fetch)
    expect(await hub.config(ID, signal())).toEqual({
      id: ID,
      name: 'Qwen',
      state: 'loading',
      reason: null,
      killed: false,
      upstream: '127.0.0.1',
      upstreamLocation: 'local',
    })
    expect(await hub.control(ID, 'start', signal())).toMatchObject({
      outcome: 'done',
      config: { id: ID, name: 'Qwen', state: 'loading', reason: null },
    })
    expect(await hub.control(ID, 'stop', signal())).toEqual({
      outcome: 'refused',
      reason: 'Model file does not exist',
    })
    expect(await hub.control(ID, 'restart', signal())).toEqual({ outcome: 'missing' })
  })

  it('explains the hub\'s host check (a plain-text 400 "Invalid host header") and nothing else', async () => {
    const plain = (text: string) =>
      new Response(text, { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    await expect(
      hubOf(fakeFetch(() => plain('Invalid host header'))).hub.configs(signal()),
    ).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringMatching(/LLMHUB_ALLOWED_HOSTS/) as unknown,
    })
    for (const answer of [
      () => plain('Bad request'),
      () => respond(400, 'Invalid host header'),
      () => respond(400, JSON.stringify({ detail: 'Invalid host header' })),
    ]) {
      const error: unknown = await hubOf(fakeFetch(answer))
        .hub.configs(signal())
        .catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).not.toMatch(/LLMHUB_ALLOWED_HOSTS/)
    }
  })

  it("places each config where the hub's proxy sends it: a LAN host is remote (D-130)", async () => {
    const onPlacesChanged = vi.fn()
    const lan = serverStatus('lan-1', 'On the NAS')
    const fetch = fakeFetch(() =>
      respond(
        200,
        JSON.stringify([
          serverStatus(ID, 'Here'),
          { ...lan, config: { ...(lan.config as object), host: '192.168.1.40' } },
        ]),
      ),
    )
    const adapter = createAdapter(
      testAdapterOptions('llmhub', fetch, { displayName: 'My Hub', onPlacesChanged }),
    )
    // Not reported yet: remote until the hub says otherwise.
    expect(adapter.modelPlace?.(ID)).toEqual({ location: 'remote', upstream: null })
    await adapter.listModels({ signal: signal() })
    expect(adapter.modelPlace?.(ID)).toEqual({ location: 'local', upstream: '127.0.0.1' })
    expect(adapter.modelPlace?.('lan-1')).toEqual({ location: 'remote', upstream: '192.168.1.40' })
    expect(onPlacesChanged).toHaveBeenCalledTimes(1)
    // The same answer again changes nothing.
    await adapter.listModels({ signal: signal() })
    expect(onPlacesChanged).toHaveBeenCalledTimes(1)
  })

  it('refuses an answer that is not a list of configs', async () => {
    const fetch = fakeFetch(() => respond(200, JSON.stringify({ configs: [] })))
    await expect(hubOf(fetch).listModels({ signal: signal() })).rejects.toMatchObject({
      code: 'unknown',
    })
  })

  it('stops its requests when the provider is removed (its lifetime ends)', async () => {
    const lifetime = new AbortController()
    let seen: AbortSignal | undefined
    const fetch = fakeFetch((_url, init) => {
      seen = init.signal
      return new Promise<Response>(() => undefined)
    })
    const adapter = createAdapter(
      testAdapterOptions('llmhub', fetch, { lifetime: lifetime.signal }),
    )
    if (!isLlmHubProvider(adapter)) throw new Error('not a hub')
    const pending = adapter.hub.configs(signal())
    await Promise.resolve()
    lifetime.abort()
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
    expect(seen?.aborted).toBe(true)
  })
})
