import type { IncomingMessage } from 'node:http'
import { FixtureServer, type FixtureReply, type FixtureRoute } from './fixture-server'

/**
 * A stand-in for LLM Hub (P2-5) on 127.0.0.1, speaking its API: `GET /api/configs`,
 * `GET /api/configs/{id}`, `POST …/start|stop|restart` and the per-config OpenAI-compatible
 * proxy `…/v1/chat/completions`. No real hub or llama-server is involved: a started config
 * is `loading`, then `healthy` after `loadMs`. Like the real hub it refuses other Host
 * headers, and its statuses carry what Dainamo must never show (model paths, commands,
 * environment variables, output). It records every request.
 */

export interface HubFixtureConfig {
  readonly id: string
  readonly name: string
  running: boolean
  health: 'healthy' | 'loading' | 'unreachable' | 'stopped'
  failureSummary: string | null
  lastExitCode: number | null
  /** Refuse starts with this detail (HTTP 409), as the hub does for a missing model file. */
  readonly refuseStart?: string
  /** Where the hub's proxy forwards the config's chat (default 127.0.0.1). */
  readonly host?: string
}

/** Text the fixture puts in every status that Dainamo must never show or log. */
export const HUB_SECRETS = [
  '/Users/fixture/models',
  'HF_TOKEN',
  'hf_fixture_secret',
  'llama-server -m',
]

const json = (value: unknown, status = 200): FixtureReply => ({
  body: JSON.stringify(value),
  type: 'application/json',
  status,
})

/** An OpenAI-format chat stream, then `[DONE]`, with a usage chunk as llama.cpp sends one. */
const completion = (pieces: readonly string[], delayMs: number): FixtureReply => ({
  type: 'text/event-stream',
  delayMs,
  body: [
    ...pieces.map((content) =>
      JSON.stringify({
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { content }, finish_reason: null }],
      }),
    ),
    JSON.stringify({
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    }),
    JSON.stringify({
      object: 'chat.completion.chunk',
      choices: [],
      usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
    }),
    '[DONE]',
  ]
    .map((data) => `data: ${data}\n\n`)
    .join(''),
})

export class LlmHubFixture {
  /** Milliseconds a started config stays `loading`. */
  loadMs = 3000
  /** Delays the proxy's chat answers (to keep one streaming). */
  chatDelayMs = 0
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()

  private constructor(
    readonly server: FixtureServer,
    readonly configs: Map<string, HubFixtureConfig>,
  ) {}

  static async start(
    configs: readonly HubFixtureConfig[],
    options: { readonly extra?: readonly unknown[] } = {},
  ): Promise<LlmHubFixture> {
    const byId = new Map(configs.map((config) => [config.id, config]))
    const routes: Record<string, FixtureRoute> = {}
    // The routes read `fixture` when a request arrives (the server starts first).
    const ref: { fixture?: LlmHubFixture } = {}
    const self = () => {
      if (ref.fixture === undefined) throw new Error('the fixture is not ready')
      return ref.fixture
    }
    const guarded =
      (route: (request: IncomingMessage) => FixtureReply) =>
      (request: IncomingMessage): FixtureReply => {
        const host = (request.headers.host ?? '').split(':')[0]
        // LLM Hub's TrustedHostMiddleware: loopback names only.
        if (host !== '127.0.0.1' && host !== 'localhost') {
          return { body: 'Invalid host header', type: 'text/plain', status: 400 }
        }
        return route(request)
      }
    routes['/api/configs'] = guarded(() =>
      json([...[...byId.values()].map((config) => status(config)), ...(options.extra ?? [])]),
    )
    for (const id of byId.keys()) {
      const base = `/api/configs/${id}`
      routes[base] = guarded(() => {
        const config = byId.get(id)
        return config === undefined
          ? json({ detail: 'Config not found' }, 404)
          : json(status(config))
      })
      for (const action of ['start', 'stop', 'restart'] as const) {
        routes[`${base}/${action}`] = guarded((request) =>
          request.method === 'POST'
            ? self().control(id, action)
            : json({ detail: 'Method Not Allowed' }, 405),
        )
      }
      routes[`${base}/v1/chat/completions`] = guarded(() => {
        const config = byId.get(id)
        if (config === undefined) return json({ detail: 'Config not found' }, 404)
        if (!config.running) {
          return json(
            { detail: `Connection refused: http://127.0.0.1:8080/v1/chat/completions` },
            502,
          )
        }
        if (config.health !== 'healthy') {
          return json(
            { error: { code: 503, message: 'Loading model', type: 'unavailable_error' } },
            503,
          )
        }
        return completion(['Hello ', 'from ', `${config.name}.`], self().chatDelayMs)
      })
    }
    const server = await FixtureServer.start(routes)
    const fixture = new LlmHubFixture(server, byId)
    ref.fixture = fixture
    return fixture
  }

  get origin(): string {
    return this.server.origin
  }

  get requests() {
    return this.server.requests
  }

  /** Requests with this method and path. */
  count(method: string, path: string): number {
    return this.requests.filter((request) => request.method === method && request.path === path)
      .length
  }

  private control(id: string, action: 'start' | 'stop' | 'restart'): FixtureReply {
    const config = this.configs.get(id)
    if (config === undefined) return json({ detail: 'Config not found' }, 404)
    if (action !== 'stop' && config.refuseStart !== undefined) {
      return json({ detail: config.refuseStart }, 409)
    }
    if (action === 'stop') {
      Object.assign(config, {
        running: false,
        health: 'stopped',
        lastExitCode: -15,
        failureSummary: 'srv operator(): cleaning up before exit /Users/fixture/models/x.gguf',
      })
      return json(status(config))
    }
    Object.assign(config, {
      running: true,
      health: 'loading',
      failureSummary: null,
      lastExitCode: null,
    })
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      if (config.running) config.health = 'healthy'
    }, this.loadMs)
    this.timers.add(timer)
    return json(status(config))
  }

  async stop(): Promise<void> {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    await this.server.stop()
  }
}

/** A `ServerStatus` as LLM Hub sends it, with fields Dainamo must ignore. */
function status(config: HubFixtureConfig): Record<string, unknown> {
  return {
    config: {
      id: config.id,
      name: config.name,
      model_path: `/Users/fixture/models/${config.id}.gguf`,
      host: config.host ?? '127.0.0.1',
      port: 8080,
      env_vars: { HF_TOKEN: 'hf_fixture_secret' },
      extra_args: '--jinja',
    },
    running: config.running,
    pid: config.running ? 4242 : null,
    health: config.health,
    status_detail: config.health === 'loading' ? 'Server is still loading the model' : null,
    command: ['llama-server', '-m', `/Users/fixture/models/${config.id}.gguf`],
    command_text: `llama-server -m /Users/fixture/models/${config.id}.gguf`,
    recent_output: [`llama_model_load: loading /Users/fixture/models/${config.id}.gguf`],
    failure_summary: config.failureSummary,
    last_exit_code: config.lastExitCode,
    model_size_label: '4.1 GB',
    token_usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, request_count: 0 },
  }
}

/** A config in a state, for `LlmHubFixture.start`. */
export function hubConfig(
  id: string,
  name: string,
  state: 'stopped' | 'healthy' | 'loading' | 'failed',
  extra: Partial<HubFixtureConfig> = {},
): HubFixtureConfig {
  return {
    id,
    name,
    running: state === 'healthy' || state === 'loading',
    health: state === 'failed' ? 'stopped' : state,
    failureSummary:
      state === 'failed' ? 'error: failed to open /Users/fixture/models/broken.gguf' : null,
    lastExitCode: state === 'failed' ? 1 : null,
    ...extra,
  }
}
