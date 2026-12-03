import { randomBytes } from 'node:crypto'
import { ModelProviderError } from '@core/ai/chat-stream'
import { endpointOriginOf } from '@shared/ai-providers'
import {
  HUB_CONFIRMATION_TTL_MS,
  HUB_WAIT,
  isHubConfigId,
  type HubAction,
  type HubConfigView,
} from '@shared/llm-hub'
import type { Logger } from '../../logging'
import type { ModelRegistryService } from '../model-registry'
import type { ModelSelection } from '../model-registry-types'
import type { HubConfig } from './hub-api'
import { isLlmHubProvider, type LlmHubProvider } from './llmhub-adapter'

/** A status read is reused this long: however often a UI asks, the hub is asked less. */
export const HUB_STATUS_REUSE_MS = 1000
/**
 * One start, stop or restart per config in this interval at most, and one start or restart
 * per hub address (D-133).
 */
export const HUB_CONTROL_INTERVAL_MS = 3000
/**
 * After Dainamo stops a config, a SIGKILL exit (the hub's stop escalates to it after 10 s) is
 * its stop, not a crash, for this long (D-131).
 */
export const HUB_OWN_STOP_MS = 120_000
/** Confirmations main keeps at most (unused ones expire after a minute anyway). */
const MAX_CONFIRMATIONS = 64
/** Failed status reads in a row after which a wait gives up. */
const MAX_WAIT_FAILURES = 3

export type HubStatusResult =
  | { readonly outcome: 'ok'; readonly configs: HubConfigView[] }
  | { readonly outcome: 'error'; readonly message: string }

export type HubControlResult =
  /** The hub did it; `config` is its state now (a start is then waited for, D-132). */
  | { readonly outcome: 'done'; readonly config: HubConfigView }
  /**
   * Nothing was sent: a start or restart needs the user's confirmation (it loads a model into
   * memory), and so does a stop while an answer streams from the model. `confirmation` is the
   * one-time token the confirmed call must carry; `streaming`: an answer streams from it.
   */
  | {
      readonly outcome: 'needs-confirmation'
      readonly confirmation: string
      readonly streaming: boolean
    }
  /**
   * Nothing was sent: this config was controlled less than `HUB_CONTROL_INTERVAL_MS` ago, or
   * another config of the same hub was started or restarted.
   */
  | { readonly outcome: 'too-soon' }
  | { readonly outcome: 'missing' }
  /** The hub refused (a port in use, a missing model file…), with its cleaned reason. */
  | { readonly outcome: 'refused'; readonly reason: string | null }
  /** The hub could not be reached or answered badly (a user-safe message). */
  | { readonly outcome: 'error'; readonly message: string }

/** Which providers a caller may use: the browser UI only enabled ones; Settings any. */
export type HubScope = 'enabled' | 'any'

export interface HubChange {
  readonly providerId: string
  readonly config: HubConfigView
}

export interface HubControlRequest {
  readonly providerId: string
  readonly configId: string
  readonly action: HubAction
  /** The token of a `needs-confirmation` answer the user confirmed, or null. */
  readonly confirmation: string | null
  readonly scope: HubScope
  /** The webContents asking: a confirmation is good only for the one it was issued to. */
  readonly senderId: number
}

export interface HubServiceDeps {
  readonly registry: Pick<
    ModelRegistryService,
    'adapterOf' | 'provider' | 'providers' | 'onChange' | 'configOf'
  >
  /** Whether an answer is streaming from this model in some window (Stop asks first). */
  readonly isStreamingFrom: (selection: ModelSelection) => boolean
  /** A config's state changed (a control, a wait's step or end): tell the UIs. */
  readonly emit: (change: HubChange) => void
  readonly log: Pick<Logger, 'info' | 'warn' | 'error'>
  readonly now?: () => number
  readonly newConfirmation?: () => string
  readonly waitIntervalMs?: number
  readonly waitTimeoutMs?: number
  readonly statusReuseMs?: number
  readonly controlIntervalMs?: number
}

export interface HubService {
  /** A hub's configs and states, read now (or within the last second); null: no such hub. */
  status(providerId: string, scope: HubScope): Promise<HubStatusResult | null>
  /** Every enabled hub's configs (the browser UI's picker, while it is open). */
  statusOfEnabled(): Promise<
    readonly { readonly providerId: string; readonly result: HubStatusResult }[]
  >
  /** Asks a hub to start, stop or restart a config; null: no such hub in `scope`. */
  control(request: HubControlRequest): Promise<HubControlResult | null>
  /** Stops waiting for a started config (the server keeps loading). */
  cancelWait(providerId: string, configId: string): boolean
  /** Configs being waited for (tests and diagnostics). */
  readonly waiting: () => number
  dispose(): void
}

interface Wait {
  readonly controller: AbortController
  readonly adapter: LlmHubProvider
  last: HubConfig
  /** Ended by something that reports the state itself (a new control, the provider's change). */
  quiet: boolean
}

/** What a confirmation token is good for: one call, from one sender, for a while. */
interface Issued {
  readonly senderId: number
  readonly providerId: string
  readonly configId: string
  readonly action: HubAction
  readonly expires: number
}

const keyOf = (providerId: string, configId: string) => `${providerId}\u0000${configId}`

const messageOf = (error: unknown, name: string): string =>
  error instanceof ModelProviderError ? error.message.slice(0, 500) : `${name} returned an error.`

/** Waits `ms`, or less if `signal` aborts. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })

/**
 * LLM Hub's status and controls (P2-5, D-131 to D-133). Main contacts a hub only on the user's
 * action: a status read while the picker or the hub's card in Settings is open (reused for a
 * second, concurrent reads shared), a start, stop or restart the user confirmed (rate-limited
 * per config and, for starts, per hub address), and the bounded wait after a start (D-132):
 * the config's state is read every 2 s until it is ready, fails or stops, for at most 3
 * minutes, until cancelled, or until the provider changes or the app quits. There is no other
 * polling. Dainamo never starts a process: the hub does.
 *
 * A start or restart, and a stop while an answer streams, first answer `needs-confirmation`
 * with a token main issued (D-133): random, good for one call within a minute, from the
 * webContents it was issued to, for the same hub, config and action. Only a call carrying it
 * is sent to the hub.
 */
export function createHubService(deps: HubServiceDeps): HubService {
  const { registry, log } = deps
  const now = deps.now ?? Date.now
  const newConfirmation = deps.newConfirmation ?? (() => randomBytes(16).toString('hex'))
  const interval = deps.waitIntervalMs ?? HUB_WAIT.intervalMs
  const timeout = deps.waitTimeoutMs ?? HUB_WAIT.timeoutMs
  const reuseMs = deps.statusReuseMs ?? HUB_STATUS_REUSE_MS
  const controlInterval = deps.controlIntervalMs ?? HUB_CONTROL_INTERVAL_MS
  const lifetime = new AbortController()
  const waits = new Map<string, Wait>()
  const reads = new Map<
    string,
    {
      readonly adapter: LlmHubProvider
      readonly at: number
      readonly result: Promise<HubConfig[] | { readonly message: string }>
    }
  >()
  /** Last action per config, and last start or restart per hub address. */
  const lastControl = new Map<string, number>()
  const lastStart = new Map<string, number>()
  const controlling = new Set<string>()
  /** Configs Dainamo stopped, and when. */
  const ownStops = new Map<string, number>()
  const issued = new Map<string, Issued>()

  const hubOf = (providerId: string, scope: HubScope): LlmHubProvider | null => {
    const adapter =
      scope === 'enabled' ? registry.provider(providerId) : registry.adapterOf(providerId)
    return isLlmHubProvider(adapter) ? adapter : null
  }

  /** The hub's address (duplicate providers of one hub share it). */
  const originOf = (providerId: string) => {
    const config = registry.configOf(providerId)
    return (config === undefined ? null : endpointOriginOf(config.baseUrl)) ?? providerId
  }

  /**
   * A config as the UIs see it. A SIGKILL exit is a failure ("possibly out of memory") unless
   * Dainamo stopped the config recently: the hub's stop escalates to SIGKILL after 10 s.
   */
  const view = (
    providerId: string,
    config: HubConfig,
    waiting: boolean,
    reason?: string | null,
  ): HubConfigView => {
    const stoppedAt = ownStops.get(keyOf(providerId, config.id))
    const ownStop = config.killed && stoppedAt !== undefined && now() - stoppedAt < HUB_OWN_STOP_MS
    const hubLocation = registry.adapterOf(providerId)?.location ?? 'remote'
    return {
      id: config.id,
      name: config.name,
      state: ownStop ? 'stopped' : config.state,
      reason: reason !== undefined ? reason : ownStop ? null : config.reason,
      waiting,
      location: hubLocation === 'remote' ? 'remote' : config.upstreamLocation,
    }
  }

  const emit = (providerId: string, config: HubConfigView) => {
    try {
      deps.emit({ providerId, config })
    } catch (error) {
      log.error('could not tell the UI of an LLM Hub change', { error })
    }
  }

  const withWaits = (providerId: string, configs: readonly HubConfig[]): HubConfigView[] =>
    configs.map((config) => view(providerId, config, waits.has(keyOf(providerId, config.id))))

  /** The hub's configs, read at most once per `reuseMs` (concurrent reads share one). */
  const read = (providerId: string, adapter: LlmHubProvider) => {
    const kept = reads.get(providerId)
    if (kept?.adapter === adapter && now() - kept.at < reuseMs) return kept.result
    const result = adapter.hub.configs(lifetime.signal).then(
      (configs) => [...configs],
      (error: unknown) => ({ message: messageOf(error, adapter.displayName) }),
    )
    reads.set(providerId, { adapter, at: now(), result })
    return result
  }

  const status = async (providerId: string, adapter: LlmHubProvider): Promise<HubStatusResult> => {
    const configs = await read(providerId, adapter)
    return 'message' in configs
      ? { outcome: 'error', message: configs.message }
      : { outcome: 'ok', configs: withWaits(providerId, configs) }
  }

  /** Ends a wait; `quietly`: without reporting its last state (something newer will). */
  const endWait = (key: string, wait: Wait, quietly: boolean) => {
    if (quietly) wait.quiet = true
    if (waits.get(key) === wait) waits.delete(key)
    wait.controller.abort()
  }

  /** Reads a started config's state until it is ready or the wait ends (D-132). */
  const waitFor = (providerId: string, adapter: LlmHubProvider, started: HubConfig) => {
    const key = keyOf(providerId, started.id)
    const previous = waits.get(key)
    if (previous !== undefined) endWait(key, previous, true)
    const wait: Wait = { controller: new AbortController(), adapter, last: started, quiet: false }
    waits.set(key, wait)
    const signal = AbortSignal.any([wait.controller.signal, lifetime.signal])
    const deadline = now() + timeout
    // Read through a call, so TypeScript does not narrow it across awaits.
    const ended = () => signal.aborted
    const run = async (): Promise<string | null> => {
      let failures = 0
      for (;;) {
        await pause(interval, signal)
        if (ended()) return null
        let config: HubConfig | null
        try {
          config = await adapter.hub.config(started.id, signal)
        } catch (error) {
          if (ended()) return null
          failures += 1
          log.warn('could not read a starting LLM Hub model', {
            providerId,
            error: error instanceof Error ? error.name : 'unknown',
          })
          if (failures >= MAX_WAIT_FAILURES) return 'LLM Hub stopped answering.'
          continue
        }
        if (ended()) return null
        failures = 0
        if (config === null) return 'LLM Hub no longer has this model.'
        wait.last = config
        if (config.state === 'ready' || config.state === 'stopped' || config.state === 'failed') {
          return null
        }
        if (now() >= deadline) return 'Not ready after 3 minutes: Dainamo stopped waiting.'
        emit(providerId, view(providerId, config, true))
      }
    }
    run()
      .then(
        (reason) => {
          const cancelled = wait.controller.signal.aborted
          endWait(key, wait, false)
          if (wait.quiet || lifetime.signal.aborted) return
          // The wait ended (ready, failed, stopped, a timeout or cancelled): its last state.
          emit(
            providerId,
            view(providerId, wait.last, false, reason ?? (cancelled ? null : undefined)),
          )
        },
        (error: unknown) => {
          endWait(key, wait, false)
          log.error('waiting for an LLM Hub model failed', { providerId, error })
        },
      )
      .catch((error: unknown) => {
        log.error('could not end a wait for an LLM Hub model', { error })
      })
  }

  /** Issues a one-time confirmation token for this sender, hub, config and action. */
  const issue = (request: HubControlRequest): string => {
    for (const [token, entry] of issued) if (entry.expires <= now()) issued.delete(token)
    // The oldest goes first once the bound is reached (a map keeps insertion order).
    while (issued.size >= MAX_CONFIRMATIONS) {
      const oldest = issued.keys().next()
      if (oldest.done === true) break
      issued.delete(oldest.value)
    }
    const token = newConfirmation()
    issued.set(token, {
      senderId: request.senderId,
      providerId: request.providerId,
      configId: request.configId,
      action: request.action,
      expires: now() + HUB_CONFIRMATION_TTL_MS,
    })
    return token
  }

  /** Whether `request` carries a token issued for exactly it; a token is used up either way. */
  const redeem = (request: HubControlRequest): boolean => {
    if (request.confirmation === null) return false
    const entry = issued.get(request.confirmation)
    issued.delete(request.confirmation)
    return (
      entry !== undefined &&
      entry.expires > now() &&
      entry.senderId === request.senderId &&
      entry.providerId === request.providerId &&
      entry.configId === request.configId &&
      entry.action === request.action
    )
  }

  const tooSoon = (at: number | undefined) => at !== undefined && now() - at < controlInterval

  const forgetOld = (map: Map<string, number>, ms: number) => {
    for (const [entry, at] of map) if (now() - at >= ms) map.delete(entry)
  }

  // A provider removed, disabled or re-pointed (a new adapter): its waits and reads end.
  const unsubscribe = registry.onChange(() => {
    for (const [key, wait] of waits) {
      const providerId = key.slice(0, key.indexOf('\u0000'))
      if (registry.adapterOf(providerId) !== wait.adapter) endWait(key, wait, true)
    }
    for (const [providerId, kept] of reads) {
      if (registry.adapterOf(providerId) !== kept.adapter) reads.delete(providerId)
    }
  })

  return {
    async status(providerId, scope) {
      const adapter = hubOf(providerId, scope)
      return adapter === null ? null : status(providerId, adapter)
    },

    async statusOfEnabled() {
      const hubs = registry.providers().filter(isLlmHubProvider)
      return Promise.all(
        hubs.map(async (adapter) => ({
          providerId: adapter.id,
          result: await status(adapter.id, adapter),
        })),
      )
    },

    async control(request) {
      const { providerId, configId, action } = request
      const adapter = hubOf(providerId, request.scope)
      if (adapter === null) return null
      if (!isHubConfigId(configId)) return { outcome: 'missing' }
      const key = keyOf(providerId, configId)
      // A start loads a model into memory or the GPU: never without the user's confirmation.
      // A stop asks first while an answer streams from the model. A token is used up even
      // when no longer needed.
      const streaming = deps.isStreamingFrom({ providerId, modelId: configId })
      const confirmed = redeem(request)
      if ((action !== 'stop' || streaming) && !confirmed) {
        return { outcome: 'needs-confirmation', confirmation: issue(request), streaming }
      }
      const origin = originOf(providerId)
      const starts = action !== 'stop'
      if (
        controlling.has(key) ||
        tooSoon(lastControl.get(key)) ||
        (starts && tooSoon(lastStart.get(origin)))
      ) {
        return { outcome: 'too-soon' }
      }
      forgetOld(lastControl, controlInterval)
      forgetOld(lastStart, controlInterval)
      forgetOld(ownStops, HUB_OWN_STOP_MS)
      lastControl.set(key, now())
      if (starts) lastStart.set(origin, now())
      controlling.add(key)
      const waitNow = waits.get(key)
      if (waitNow !== undefined) endWait(key, waitNow, true)
      reads.delete(providerId)
      log.info('asked LLM Hub to change a model server', { providerId, action })
      try {
        const result = await adapter.hub.control(configId, action, lifetime.signal)
        if (result.outcome !== 'done') {
          log.warn('LLM Hub did not change a model server', {
            providerId,
            action,
            outcome: result.outcome,
          })
          return result
        }
        if (action === 'stop') ownStops.set(key, now())
        else ownStops.delete(key)
        const waiting =
          action !== 'stop' &&
          (result.config.state === 'loading' || result.config.state === 'unreachable')
        if (waiting) waitFor(providerId, adapter, result.config)
        const shown = view(providerId, result.config, waiting)
        emit(providerId, shown)
        return { outcome: 'done', config: shown }
      } catch (error) {
        if (!(error instanceof ModelProviderError)) {
          log.error('controlling an LLM Hub model failed', { providerId, action, error })
        }
        return { outcome: 'error', message: messageOf(error, adapter.displayName) }
      } finally {
        controlling.delete(key)
        reads.delete(providerId)
      }
    },

    cancelWait(providerId, configId) {
      const key = keyOf(providerId, configId)
      const wait = waits.get(key)
      if (wait === undefined) return false
      wait.controller.abort()
      return true
    },

    waiting: () => waits.size,

    dispose() {
      unsubscribe()
      lifetime.abort()
      for (const [key, wait] of waits) endWait(key, wait, true)
      reads.clear()
      issued.clear()
    },
  }
}
