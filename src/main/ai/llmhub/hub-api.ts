import { z } from 'zod'
import type { ProviderLocation } from '@core/ai/types'
import {
  cleanHubConfigName,
  cleanHubReason,
  hubUpstreamLocation,
  isHubConfigId,
  MAX_HUB_CONFIGS,
  MAX_HUB_HOST_LENGTH,
  type HubConfigState,
} from '@shared/llm-hub'

/**
 * LLM Hub's answers (P2-5, D-131), read as untrusted data: a `ServerStatus` for each config
 * (`GET /api/configs`, `GET /api/configs/{id}`, and the answers of start, stop and restart).
 * Only the fields Dainamo uses are read: the config's id, name and host, `running`, `health`,
 * the failure summary and the last exit code. The model path, command, environment, recent
 * output and everything else the hub sends are ignored and never shown or logged. The host
 * is never shown either: it only decides where the config's chat goes (D-130).
 */

/** A config as main keeps it (the renderer's view adds whether Dainamo waits for it). */
export interface HubConfig {
  readonly id: string
  readonly name: string
  readonly state: HubConfigState
  readonly reason: string | null
  /**
   * The hub stopped it with SIGKILL (exit -9 or 137), shown as a failure ("possibly out of
   * memory") unless Dainamo asked for the stop (`hub-service.ts`, D-131).
   */
  readonly killed: boolean
  /**
   * Where the hub's proxy forwards the config's chat (D-130): the config's host, lowercased
   * (null when the hub did not send one), and whether that is the hub's own machine. A config
   * without a readable host is remote.
   */
  readonly upstream: string | null
  readonly upstreamLocation: ProviderLocation
}

const serverStatusSchema = z.object({
  config: z.object({ id: z.string(), name: z.string(), host: z.string().optional() }),
  running: z.boolean().optional(),
  health: z.string().optional(),
  failure_summary: z.string().nullable().optional(),
  last_exit_code: z.number().nullable().optional(),
})

type ServerStatus = z.infer<typeof serverStatusSchema>

/**
 * Exit codes of a server that was stopped: 0, or SIGTERM, which the hub sends on a stop.
 * Python reports a signal as its negative number; a shell as 128 + it. Anything else with a
 * failure summary is a failure.
 */
const STOPPED_EXIT_CODES: ReadonlySet<number> = new Set([0, -15, 143])
/**
 * SIGKILL: the hub's stop escalates to it after 10 s, but so does the system when it runs out
 * of memory. Shown as a failure unless Dainamo asked for the stop.
 */
const KILLED_EXIT_CODES: ReadonlySet<number> = new Set([-9, 137])

/** A SIGKILL'd server's reason, when Dainamo did not stop it. */
export const KILLED_REASON = 'Stopped unexpectedly, possibly out of memory.'

/** The state Dainamo shows for a hub status (D-131). */
export function hubStateOf(status: ServerStatus): {
  readonly state: HubConfigState
  readonly reason: string | null
  readonly killed: boolean
} {
  if (status.running === true) {
    if (status.health === 'healthy') return { state: 'ready', reason: null, killed: false }
    if (status.health === 'loading') return { state: 'loading', reason: null, killed: false }
    return { state: 'unreachable', reason: null, killed: false }
  }
  const exit = status.last_exit_code
  const summary = status.failure_summary
  if (typeof exit === 'number' && KILLED_EXIT_CODES.has(exit)) {
    return { state: 'failed', reason: KILLED_REASON, killed: true }
  }
  const failed =
    typeof summary === 'string' &&
    typeof exit === 'number' &&
    Number.isInteger(exit) &&
    !STOPPED_EXIT_CODES.has(exit)
  if (!failed) return { state: 'stopped', reason: null, killed: false }
  return {
    state: 'failed',
    reason: cleanHubReason(summary) ?? `Exited with code ${String(exit)}`,
    killed: false,
  }
}

/** One config from a hub status, or null if it is not one Dainamo can use. */
export function parseHubConfig(value: unknown): HubConfig | null {
  const parsed = serverStatusSchema.safeParse(value)
  if (!parsed.success) return null
  const { id, name, host } = parsed.data.config
  if (!isHubConfigId(id)) return null
  const upstream =
    host === undefined || host.length > MAX_HUB_HOST_LENGTH ? null : host.trim().toLowerCase()
  return {
    id,
    name: cleanHubConfigName(name, id),
    ...hubStateOf(parsed.data),
    upstream,
    upstreamLocation: upstream === null ? 'remote' : hubUpstreamLocation(upstream),
  }
}

/**
 * The configs of `GET /api/configs`: the first `MAX_HUB_CONFIGS` usable ones, each id once.
 * Null if the answer is not a list.
 */
export function parseHubConfigs(value: unknown): HubConfig[] | null {
  if (!Array.isArray(value)) return null
  const configs = new Map<string, HubConfig>()
  // Entries are looked at up to a bound, however long the list is.
  for (const entry of value.slice(0, MAX_HUB_CONFIGS * 4) as unknown[]) {
    const config = parseHubConfig(entry)
    if (config === null || configs.has(config.id)) continue
    configs.set(config.id, config)
    if (configs.size >= MAX_HUB_CONFIGS) break
  }
  return [...configs.values()]
}

/** The `detail` of a FastAPI error body (`{"detail": "…"}`), cleaned; null if there is none. */
export function hubErrorDetail(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null
  const detail = (body as { readonly detail?: unknown }).detail
  return typeof detail === 'string' ? cleanHubReason(detail) : null
}
