import { describe, expect, it } from 'vitest'
import { MAX_HUB_CONFIGS } from '@shared/llm-hub'
import { hubErrorDetail, KILLED_REASON, parseHubConfig, parseHubConfigs } from './hub-api'
import { serverStatus } from './test-support'

describe('LLM Hub status parsing (P2-5, D-131)', () => {
  it.each([
    [{ running: true, health: 'healthy' }, 'ready'],
    [{ running: true, health: 'loading' }, 'loading'],
    [{ running: true, health: 'unreachable' }, 'unreachable'],
    [{ running: true, health: 'something new' }, 'unreachable'],
    [{ running: false, health: 'stopped' }, 'stopped'],
    // A stop (SIGTERM, which the hub sends) is not a failure.
    [{ running: false, failure_summary: 'srv shutting down', last_exit_code: -15 }, 'stopped'],
    [{ running: false, failure_summary: 'srv shutting down', last_exit_code: 143 }, 'stopped'],
    // SIGKILL may be the system out of memory: a failure (the service knows its own stops).
    [{ running: false, failure_summary: 'killed', last_exit_code: -9 }, 'failed'],
    [{ running: false, last_exit_code: 137 }, 'failed'],
    [{ running: false, failure_summary: 'Untracked externally started server' }, 'stopped'],
    [{ running: false, failure_summary: 'CUDA out of memory', last_exit_code: 1 }, 'failed'],
    [{ running: false, failure_summary: 'segfault', last_exit_code: -11 }, 'failed'],
  ])('maps %j to %s', (fields, state) => {
    expect(parseHubConfig(serverStatus('a-1', 'A', fields))?.state).toBe(state)
  })

  it('marks a SIGKILL exit as killed, possibly out of memory', () => {
    expect(
      parseHubConfig(serverStatus('a-1', 'A', { running: false, last_exit_code: -9 })),
    ).toMatchObject({ state: 'failed', reason: KILLED_REASON, killed: true })
  })

  it.each([
    ['127.0.0.1', 'local'],
    ['localhost', 'local'],
    ['::1', 'local'],
    ['[::1]', 'local'],
    ['0.0.0.0', 'local'],
    ['', 'local'],
    ['192.168.1.20', 'remote'],
    ['gpu-box.local', 'remote'],
    ['nas', 'remote'],
    ['10.0.0.5', 'remote'],
    ['example.com', 'remote'],
    ['h'.repeat(300), 'remote'],
  ])("places a config whose host is %j: %s (where the hub's proxy forwards, D-130)", (host, at) => {
    const status = serverStatus('a-1', 'A')
    const withHost = { ...status, config: { ...(status.config as object), host } }
    expect(parseHubConfig(withHost)?.upstreamLocation).toBe(at)
  })

  it('places a config without a host as remote', () => {
    expect(parseHubConfig({ config: { id: 'a-1', name: 'A' }, running: false })).toMatchObject({
      upstream: null,
      upstreamLocation: 'remote',
    })
  })

  it('reads only the id, name, host and state: never paths, commands, environment or output', () => {
    const config = parseHubConfig(
      serverStatus('a-1', 'Qwen 7B', {
        running: false,
        last_exit_code: 1,
        failure_summary: 'failed to open /Users/me/models/private.gguf',
      }),
    )
    expect(config).toEqual({
      id: 'a-1',
      name: 'Qwen 7B',
      state: 'failed',
      reason: 'failed to open …',
      killed: false,
      upstream: '127.0.0.1',
      upstreamLocation: 'local',
    })
    expect(JSON.stringify(config)).not.toMatch(/private|secret|llama-server|HF_TOKEN/)
  })

  it('skips malformed entries and ids that could change a URL path', () => {
    const configs = parseHubConfigs([
      serverStatus('../../api/settings', 'Traversal'),
      serverStatus('a/b', 'Slash'),
      serverStatus('..', 'Dots'),
      serverStatus('export', 'Shadowed by the hub'),
      serverStatus('import', 'Shadowed by the hub'),
      { config: { id: 7, name: 'Number' } },
      { nothing: true },
      'text',
      null,
      serverStatus('ok-1', 'Fine'),
      serverStatus('ok-1', 'Duplicate'),
    ])
    expect(configs).toEqual([
      {
        id: 'ok-1',
        name: 'Fine',
        state: 'stopped',
        reason: null,
        killed: false,
        upstream: '127.0.0.1',
        upstreamLocation: 'local',
      },
    ])
  })

  it('cleans hostile names (bidi, zero-width, very long)', () => {
    const [config] = parseHubConfigs([
      serverStatus('n-1', `\u202eevil\u200b${'x'.repeat(50_000)}`),
    ]) ?? [undefined]
    expect(config?.name.startsWith('evilx')).toBe(true)
    expect(config?.name.length).toBeLessThanOrEqual(120)
    expect(config?.name).not.toMatch(/[\u202e\u200b]/)
  })

  it('bounds a huge list', () => {
    const many = Array.from({ length: 50_000 }, (_, index) =>
      serverStatus(`c-${String(index)}`, `Model ${String(index)}`),
    )
    expect(parseHubConfigs(many)).toHaveLength(MAX_HUB_CONFIGS)
    // Junk at the start does not make Dainamo read the whole list.
    const junk = [...Array.from({ length: 50_000 }, () => ({})), serverStatus('late', 'Late')]
    expect(parseHubConfigs(junk)).toEqual([])
  })

  it('refuses an answer that is not a list', () => {
    expect(parseHubConfigs({ configs: [] })).toBeNull()
    expect(parseHubConfigs('[]')).toBeNull()
  })

  it("reads a FastAPI error's detail, cleaned", () => {
    expect(hubErrorDetail({ detail: 'Model file does not exist: /srv/m.gguf' })).toBe(
      'Model file does not exist',
    )
    expect(hubErrorDetail({ detail: 'Port 127.0.0.1:8080 is already in use.' })).toBe(
      'Port 127.0.0.1:8080 is already in use.',
    )
    expect(hubErrorDetail({ detail: [{ msg: 'validation' }] })).toBeNull()
    expect(hubErrorDetail(null)).toBeNull()
  })
})
