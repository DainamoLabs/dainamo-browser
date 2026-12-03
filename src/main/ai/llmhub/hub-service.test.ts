import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ModelProviderError } from '@core/ai/chat-stream'
import type { ModelProvider } from '@core/ai/types'
import type { HubAction, HubConfigState } from '@shared/llm-hub'
import type { ProviderConfig } from '../provider-store'
import { KILLED_REASON, type HubConfig } from './hub-api'
import {
  createHubService,
  HUB_OWN_STOP_MS,
  type HubChange,
  type HubScope,
  type HubService,
} from './hub-service'
import type { HubControlResult, LlmHubClient, LlmHubProvider } from './llmhub-adapter'

const HUB = 'llmhub-0123456789ab'
const ID = 'cfg-1'
const SENDER = 7

const config = (
  state: HubConfigState,
  reason: string | null = null,
  killed = false,
): HubConfig => ({
  id: ID,
  name: 'Qwen',
  state,
  reason,
  killed,
  upstream: '127.0.0.1',
  upstreamLocation: 'local',
})

interface FakeHub extends LlmHubProvider {
  readonly hub: LlmHubClient & {
    readonly configs: ReturnType<typeof vi.fn<LlmHubClient['configs']>>
    readonly config: ReturnType<typeof vi.fn<LlmHubClient['config']>>
    readonly control: ReturnType<typeof vi.fn<LlmHubClient['control']>>
  }
}

function fakeHub(id = HUB): FakeHub {
  return {
    id,
    displayName: 'My Hub',
    location: 'local',
    listModels: () => Promise.resolve([]),
    capabilities: () => Promise.reject(new Error('unused')),
    chat: () => ({
      [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error('unused')) }),
    }),
    hub: {
      configs: vi.fn<LlmHubClient['configs']>(() => Promise.resolve([config('stopped')])),
      config: vi.fn<LlmHubClient['config']>(() => Promise.resolve(config('loading'))),
      control: vi.fn<LlmHubClient['control']>((): Promise<HubControlResult> =>
        Promise.resolve({ outcome: 'done', config: config('loading') }),
      ),
    },
  }
}

let adapters: Map<string, { adapter: ModelProvider; enabled: boolean; baseUrl: string }>
let listeners: Set<() => void>
let changes: HubChange[]
let streaming: boolean
let service: HubService
let hub: FakeHub
let tokens: number

const registry = {
  adapterOf: (id: string) => adapters.get(id)?.adapter ?? null,
  provider: (id: string) => {
    const entry = adapters.get(id)
    return entry?.enabled === true ? entry.adapter : null
  },
  providers: () =>
    [...adapters.values()].filter((entry) => entry.enabled).map((entry) => entry.adapter),
  onChange: (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  configOf: (id: string) => {
    const entry = adapters.get(id)
    // Only the address matters to the service.
    return entry === undefined ? undefined : ({ baseUrl: entry.baseUrl } as ProviderConfig)
  },
}

const silent = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

beforeEach(() => {
  vi.useFakeTimers()
  hub = fakeHub()
  adapters = new Map([[HUB, { adapter: hub, enabled: true, baseUrl: 'http://127.0.0.1:8005' }]])
  listeners = new Set()
  changes = []
  streaming = false
  tokens = 0
  service = createHubService({
    registry,
    isStreamingFrom: () => streaming,
    emit: (change) => changes.push(change),
    log: silent,
    now: () => Date.now(),
    newConfirmation: () => {
      tokens += 1
      return tokens.toString(16).padStart(32, '0')
    },
  })
})

afterEach(() => {
  service.dispose()
  vi.useRealTimers()
})

/** One call, as the IPC handler makes it. */
const ask = (
  configId: string,
  action: HubAction,
  confirmation: string | null = null,
  options: { providerId?: string; scope?: HubScope; senderId?: number } = {},
) =>
  service.control({
    providerId: options.providerId ?? HUB,
    configId,
    action,
    confirmation,
    scope: options.scope ?? 'any',
    senderId: options.senderId ?? SENDER,
  })

/** Asks, then confirms with the token main issued (what the UIs do). */
async function confirmed(
  configId: string,
  action: HubAction,
  options: { providerId?: string; scope?: HubScope } = {},
) {
  const first = await ask(configId, action, null, options)
  if (first?.outcome !== 'needs-confirmation') return first
  return ask(configId, action, first.confirmation, options)
}

/** Lets the wait run `steps` status reads (2 s apart). */
async function advance(steps: number): Promise<void> {
  for (let step = 0; step < steps; step += 1) await vi.advanceTimersByTimeAsync(2000)
}

describe('LLM Hub service (P2-5, D-131 to D-133)', () => {
  it('never starts or restarts without a confirmation it issued', async () => {
    expect(await ask(ID, 'start')).toEqual({
      outcome: 'needs-confirmation',
      confirmation: '1'.padStart(32, '0'),
      streaming: false,
    })
    expect(await ask(ID, 'restart')).toMatchObject({ outcome: 'needs-confirmation' })
    // A token main never issued is not a confirmation.
    expect(await ask(ID, 'start', 'f'.repeat(32))).toMatchObject({
      outcome: 'needs-confirmation',
    })
    expect(hub.hub.control).not.toHaveBeenCalled()
    expect(await confirmed(ID, 'start')).toMatchObject({ outcome: 'done' })
    expect(hub.hub.control).toHaveBeenCalledTimes(1)
  })

  it('binds a confirmation to its sender, hub, config and action, once, for a minute', async () => {
    adapters.set('llmhub-00000000000b', {
      adapter: fakeHub('llmhub-00000000000b'),
      enabled: true,
      baseUrl: 'http://127.0.0.1:8006',
    })
    const tokenFor = async () => {
      const answer = await ask(ID, 'start')
      if (answer?.outcome !== 'needs-confirmation') throw new Error('no confirmation')
      return answer.confirmation
    }
    expect(await ask(ID, 'start', await tokenFor(), { senderId: 8 })).toMatchObject({
      outcome: 'needs-confirmation',
    })
    expect(await ask('cfg-2', 'start', await tokenFor())).toMatchObject({
      outcome: 'needs-confirmation',
    })
    expect(await ask(ID, 'restart', await tokenFor())).toMatchObject({
      outcome: 'needs-confirmation',
    })
    expect(
      await ask(ID, 'start', await tokenFor(), { providerId: 'llmhub-00000000000b' }),
    ).toMatchObject({ outcome: 'needs-confirmation' })
    const late = await tokenFor()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await ask(ID, 'start', late)).toMatchObject({ outcome: 'needs-confirmation' })
    expect(hub.hub.control).not.toHaveBeenCalled()
    // A token works once: a mismatched use spends it too.
    const token = await tokenFor()
    expect(await ask(ID, 'start', token, { senderId: 8 })).toMatchObject({
      outcome: 'needs-confirmation',
    })
    expect(await ask(ID, 'start', token)).toMatchObject({ outcome: 'needs-confirmation' })
    const good = await tokenFor()
    expect(await ask(ID, 'start', good)).toMatchObject({ outcome: 'done' })
    await vi.advanceTimersByTimeAsync(3000)
    expect(await ask(ID, 'start', good)).toMatchObject({ outcome: 'needs-confirmation' })
    expect(hub.hub.control).toHaveBeenCalledTimes(1)
  })

  it('asks before a stop only while an answer streams from the model', async () => {
    streaming = true
    const answer = await ask(ID, 'stop')
    expect(answer).toMatchObject({ outcome: 'needs-confirmation', streaming: true })
    expect(hub.hub.control).not.toHaveBeenCalled()
    hub.hub.control.mockResolvedValueOnce({ outcome: 'done', config: config('stopped') })
    if (answer?.outcome !== 'needs-confirmation') throw new Error('no confirmation')
    expect(await ask(ID, 'stop', answer.confirmation)).toMatchObject({ outcome: 'done' })
    streaming = false
    await vi.advanceTimersByTimeAsync(3000)
    hub.hub.control.mockResolvedValueOnce({ outcome: 'done', config: config('stopped') })
    expect(await ask(ID, 'stop')).toMatchObject({ outcome: 'done' })
    expect(hub.hub.control).toHaveBeenCalledTimes(2)
    // A restart while streaming says so, for the question's wording.
    streaming = true
    await vi.advanceTimersByTimeAsync(3000)
    expect(await ask(ID, 'restart')).toMatchObject({ streaming: true })
  })

  it('waits for a started config until it is ready, then stops reading', async () => {
    hub.hub.config
      .mockResolvedValueOnce(config('loading'))
      .mockResolvedValueOnce(config('loading'))
      .mockResolvedValueOnce(config('ready'))
    const result = await confirmed(ID, 'start')
    expect(result).toEqual({
      outcome: 'done',
      config: {
        id: ID,
        name: 'Qwen',
        state: 'loading',
        reason: null,
        waiting: true,
        location: 'local',
      },
    })
    expect(service.waiting()).toBe(1)
    await advance(3)
    expect(changes.map((change) => [change.config.state, change.config.waiting])).toEqual([
      ['loading', true],
      ['loading', true],
      ['loading', true],
      ['ready', false],
    ])
    expect(service.waiting()).toBe(0)
    // No polling after the wait.
    await advance(30)
    expect(hub.hub.config).toHaveBeenCalledTimes(3)
    expect(hub.hub.configs).not.toHaveBeenCalled()
  })

  it('ends the wait when the server fails, with its reason', async () => {
    hub.hub.config.mockResolvedValueOnce(config('failed', 'CUDA out of memory'))
    await confirmed(ID, 'start')
    await advance(1)
    expect(changes.at(-1)?.config).toEqual({
      id: ID,
      name: 'Qwen',
      state: 'failed',
      reason: 'CUDA out of memory',
      waiting: false,
      location: 'local',
    })
    await advance(5)
    expect(hub.hub.config).toHaveBeenCalledTimes(1)
  })

  it('shows a SIGKILL exit as a failure, unless Dainamo just stopped the config', async () => {
    const killed = config('failed', KILLED_REASON, true)
    // Killed while loading (the system ran out of memory): a failure.
    hub.hub.config.mockResolvedValueOnce(killed)
    await confirmed(ID, 'start')
    await advance(1)
    expect(changes.at(-1)?.config).toMatchObject({ state: 'failed', reason: KILLED_REASON })
    // Dainamo's stop, which the hub escalated to SIGKILL: stopped.
    await vi.advanceTimersByTimeAsync(3000)
    hub.hub.control.mockResolvedValueOnce({ outcome: 'done', config: killed })
    expect(await ask(ID, 'stop')).toMatchObject({
      outcome: 'done',
      config: { state: 'stopped', reason: null },
    })
    hub.hub.configs.mockResolvedValue([killed])
    await vi.advanceTimersByTimeAsync(1000)
    expect(await service.status(HUB, 'any')).toMatchObject({
      configs: [{ state: 'stopped', reason: null }],
    })
    // Long after that stop, a SIGKILL exit is a failure again.
    await vi.advanceTimersByTimeAsync(HUB_OWN_STOP_MS)
    expect(await service.status(HUB, 'any')).toMatchObject({
      configs: [{ state: 'failed', reason: KILLED_REASON }],
    })
  })

  it('gives up after 3 minutes', async () => {
    await confirmed(ID, 'start')
    await advance(95)
    expect(hub.hub.config.mock.calls.length).toBeLessThanOrEqual(91)
    expect(service.waiting()).toBe(0)
    expect(changes.at(-1)?.config).toMatchObject({
      state: 'loading',
      waiting: false,
      reason: expect.stringMatching(/3 minutes/) as unknown,
    })
    const calls = hub.hub.config.mock.calls.length
    await advance(10)
    expect(hub.hub.config).toHaveBeenCalledTimes(calls)
  })

  it('gives up when the hub stops answering', async () => {
    hub.hub.config.mockRejectedValue(new ModelProviderError('unavailable', 'gone'))
    await confirmed(ID, 'start')
    await advance(3)
    expect(service.waiting()).toBe(0)
    expect(changes.at(-1)?.config).toMatchObject({
      waiting: false,
      reason: 'LLM Hub stopped answering.',
    })
  })

  it('stops waiting when cancelled (the server keeps loading)', async () => {
    await confirmed(ID, 'start')
    await advance(1)
    expect(service.cancelWait(HUB, ID)).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(service.waiting()).toBe(0)
    expect(changes.at(-1)?.config).toMatchObject({ state: 'loading', waiting: false, reason: null })
    const calls = hub.hub.config.mock.calls.length
    await advance(10)
    expect(hub.hub.config).toHaveBeenCalledTimes(calls)
    expect(hub.hub.control).toHaveBeenCalledTimes(1)
    expect(service.cancelWait(HUB, ID)).toBe(false)
  })

  it('stops waiting when the provider changes or the service ends', async () => {
    await confirmed(ID, 'start')
    adapters.set(HUB, { adapter: fakeHub(), enabled: true, baseUrl: 'http://127.0.0.1:8005' })
    for (const listener of listeners) listener()
    await advance(5)
    expect(service.waiting()).toBe(0)
    expect(hub.hub.config).not.toHaveBeenCalled()

    const other = fakeHub()
    adapters.set(HUB, { adapter: other, enabled: true, baseUrl: 'http://127.0.0.1:8005' })
    await vi.advanceTimersByTimeAsync(3000)
    await confirmed(ID, 'start')
    service.dispose()
    await advance(5)
    expect(other.hub.config).not.toHaveBeenCalled()
  })

  it('limits controls per config', async () => {
    expect(await confirmed(ID, 'start')).toMatchObject({ outcome: 'done' })
    expect(await ask(ID, 'stop')).toEqual({ outcome: 'too-soon' })
    // Another config's stop is not limited by this one.
    hub.hub.control.mockResolvedValueOnce({ outcome: 'done', config: config('stopped') })
    expect(await ask('cfg-2', 'stop')).toMatchObject({ outcome: 'done' })
    await vi.advanceTimersByTimeAsync(3000)
    hub.hub.control.mockResolvedValueOnce({ outcome: 'done', config: config('stopped') })
    expect(await ask(ID, 'stop')).toMatchObject({ outcome: 'done' })
    expect(hub.hub.control).toHaveBeenCalledTimes(3)
    // A stop ends the wait for its config without reporting a stale state after it.
    await advance(3)
    expect(changes.filter((change) => change.config.id === ID).at(-1)?.config.state).toBe('stopped')
  })

  it('limits starts per hub address, across configs and duplicate providers', async () => {
    const twin = fakeHub('llmhub-00000000000c')
    adapters.set(twin.id, { adapter: twin, enabled: true, baseUrl: 'http://127.0.0.1:8005' })
    expect(await confirmed(ID, 'start')).toMatchObject({ outcome: 'done' })
    expect(await confirmed('cfg-2', 'start')).toEqual({ outcome: 'too-soon' })
    expect(await confirmed('cfg-3', 'restart', { providerId: twin.id })).toEqual({
      outcome: 'too-soon',
    })
    expect(twin.hub.control).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(3000)
    expect(await confirmed('cfg-3', 'restart', { providerId: twin.id })).toMatchObject({
      outcome: 'done',
    })
    expect(hub.hub.control).toHaveBeenCalledTimes(1)
  })

  it("passes on the hub's refusals and errors", async () => {
    hub.hub.control.mockResolvedValueOnce({ outcome: 'refused', reason: 'Port in use' })
    expect(await confirmed(ID, 'start')).toEqual({
      outcome: 'refused',
      reason: 'Port in use',
    })
    await vi.advanceTimersByTimeAsync(3000)
    hub.hub.control.mockRejectedValueOnce(
      new ModelProviderError('unavailable', "Couldn't reach My Hub."),
    )
    expect(await confirmed(ID, 'start')).toEqual({
      outcome: 'error',
      message: "Couldn't reach My Hub.",
    })
    expect(service.waiting()).toBe(0)
  })

  it('reuses a status read for a second and shares concurrent reads', async () => {
    const [first, second] = await Promise.all([
      service.status(HUB, 'any'),
      service.status(HUB, 'any'),
    ])
    expect(first).toEqual(second)
    expect(first).toEqual({
      outcome: 'ok',
      configs: [
        {
          id: ID,
          name: 'Qwen',
          state: 'stopped',
          reason: null,
          waiting: false,
          location: 'local',
        },
      ],
    })
    await service.status(HUB, 'any')
    expect(hub.hub.configs).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000)
    await service.status(HUB, 'any')
    expect(hub.hub.configs).toHaveBeenCalledTimes(2)
  })

  it("says which configs' chats leave this device (D-130)", async () => {
    hub.hub.configs.mockResolvedValue([
      config('ready'),
      { ...config('ready'), id: 'nas', upstream: '192.168.1.40', upstreamLocation: 'remote' },
    ])
    expect(await service.status(HUB, 'any')).toMatchObject({
      configs: [{ location: 'local' }, { id: 'nas', location: 'remote' }],
    })
    // A hub off this device: every config is remote.
    const far: FakeHub = { ...fakeHub('llmhub-00000000000e'), location: 'remote' }
    far.hub.configs.mockResolvedValue([config('ready')])
    adapters.set(far.id, { adapter: far, enabled: true, baseUrl: 'http://192.168.1.9:8005' })
    expect(await service.status(far.id, 'any')).toMatchObject({
      configs: [{ location: 'remote' }],
    })
  })

  it('reports a status read that failed as a user-safe message', async () => {
    hub.hub.configs.mockRejectedValueOnce(
      new ModelProviderError('unavailable', "Couldn't reach My Hub."),
    )
    expect(await service.status(HUB, 'any')).toEqual({
      outcome: 'error',
      message: "Couldn't reach My Hub.",
    })
  })

  it('gives the browser UI enabled hubs only', async () => {
    const disabled = fakeHub('llmhub-00000000000d')
    adapters.set(disabled.id, {
      adapter: disabled,
      enabled: false,
      baseUrl: 'http://127.0.0.1:8007',
    })
    const notHub: ModelProvider = { ...fakeHub('ollama-0123456789ab') }
    delete (notHub as { hub?: unknown }).hub
    adapters.set(notHub.id, { adapter: notHub, enabled: true, baseUrl: 'http://127.0.0.1:11434' })
    expect((await service.statusOfEnabled()).map((entry) => entry.providerId)).toEqual([HUB])
    expect(await service.status(disabled.id, 'enabled')).toBeNull()
    expect(await service.status(disabled.id, 'any')).toMatchObject({ outcome: 'ok' })
    expect(await confirmed(ID, 'start', { providerId: disabled.id, scope: 'enabled' })).toBeNull()
    expect(await service.status(notHub.id, 'any')).toBeNull()
    expect(disabled.hub.control).not.toHaveBeenCalled()
  })

  it('refuses ids that could change a URL path', async () => {
    expect(await confirmed('../x', 'start')).toEqual({ outcome: 'missing' })
    expect(await confirmed('export', 'start')).toEqual({ outcome: 'missing' })
    expect(hub.hub.control).not.toHaveBeenCalled()
  })
})
