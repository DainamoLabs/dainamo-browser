import { cleanDisplayText } from './ai-providers'
import { addressSpaceOfHost, addressSpaceOfIp } from './security/local-network'

/**
 * LLM Hub (P2-5, D-130 to D-134): a local manager of llama.cpp servers that Dainamo talks to
 * over its HTTP API. Each of the hub's server configs is one model. Pure, Electron-free: the
 * states, bounds and text cleaning that main and the renderers share.
 */

/**
 * A config's state as Dainamo shows it (D-131), mapped from the hub's `running`, `health`
 * and diagnostics:
 * - `ready`: running and its health check passes (the hub's `healthy`);
 * - `loading`: started, still loading the model;
 * - `unreachable`: running, but its server does not answer its health check;
 * - `stopped`: not running (never started, or stopped by the user);
 * - `failed`: not running because it exited with an error (a short reason is shown).
 */
export const HUB_CONFIG_STATES = ['ready', 'loading', 'unreachable', 'stopped', 'failed'] as const
export type HubConfigState = (typeof HUB_CONFIG_STATES)[number]

/** What the user can ask the hub to do with a config. Dainamo never runs a process itself. */
export const HUB_ACTIONS = ['start', 'stop', 'restart'] as const
export type HubAction = (typeof HUB_ACTIONS)[number]

/** Configs of one hub that Dainamo reads at most; a longer list is cut. */
export const MAX_HUB_CONFIGS = 200
/** Config ids Dainamo uses (they go into URL paths): the hub's are UUIDs. */
export const MAX_HUB_CONFIG_ID_LENGTH = 128
/**
 * Letters, digits, dot, underscore and dash; never `.` or `..` alone (no path tricks), and
 * never a literal segment of LLM Hub's own routes under `/api/configs/` (`export`, `import`),
 * which the hub would route elsewhere.
 */
export const HUB_CONFIG_ID_PATTERN = /^(?!\.{1,2}$)(?!(?:export|import)$)[A-Za-z0-9._-]{1,128}$/
/** A config's name as shown (the model's name in pickers). */
export const MAX_HUB_CONFIG_NAME_LENGTH = 120
/** A failure's reason as shown: one short, cleaned line. */
export const MAX_HUB_REASON_LENGTH = 160

/**
 * Waiting for a started config to become ready (D-132): its status is read every
 * `intervalMs`, for at most `timeoutMs`, and the wait can be cancelled.
 */
export const HUB_WAIT = { intervalMs: 2000, timeoutMs: 180_000 } as const

/** One config as a renderer sees it: no path, command, environment or output (D-131). */
export interface HubConfigView {
  readonly id: string
  readonly name: string
  readonly state: HubConfigState
  /** Why it failed or cannot be reached; cleaned and short. Null otherwise. */
  readonly reason: string | null
  /** Dainamo is waiting for it to become ready after a start (D-132). */
  readonly waiting: boolean
  /**
   * Where its chats go (D-130): `remote` when the hub forwards them off the hub's machine
   * (the config's host), or the hub itself is not on this device.
   */
  readonly location: 'local' | 'remote'
}

export function isHubConfigId(id: string): boolean {
  return HUB_CONFIG_ID_PATTERN.test(id)
}

/**
 * LLM Hub's own messages that end in a path (`process_manager.py`): only the text before the
 * colon is shown.
 */
const KNOWN_PATH_MESSAGES = ['Model file does not exist', 'MMProj file does not exist'] as const

/**
 * Where a file path starts, after the start of the line or a character that is not a letter,
 * digit or underscore: `/` or `\` followed by a non-space (UNC `\\server\share` too), `./`,
 * `../`, `~`, a drive (`C:\`, `C:/`), `file:`, `%VAR%`, `$VAR` or `${VAR}`.
 */
const PATH_START =
  /(^|[^A-Za-z0-9_])(file:|~|\.{1,2}[\\/]|%[A-Za-z_]\w*%|\$\{?[A-Za-z_]\w*\}?|[A-Za-z]:[\\/]|[\\/](?=\S))/i
/** A file name extension that ends a path (the redaction stops after it). */
const PATH_END =
  /\.(?:gguf|ggml|bin|safetensors|onnx|pt|pth|json|ya?ml|toml|ini|cfg|txt|log|py|sh|bat|ps1|exe|dll|so|dylib)(?![A-Za-z0-9_])/i

/**
 * One line with its file paths replaced by "…": from where a path starts to the end of the
 * line, or to the end of a known file name extension (paths may hold spaces).
 */
function redactPaths(line: string): string {
  let shown = ''
  let rest = line
  // Bounded: a line of 2,000 characters is cut long before this.
  for (let found = 0; found < 100; found += 1) {
    const match = PATH_START.exec(rest)
    if (match === null) break
    const start = match.index + (match[1]?.length ?? 0)
    shown += `${rest.slice(0, start)}…`
    const path = rest.slice(start)
    const end = PATH_END.exec(path)
    if (end === null) return shown
    rest = path.slice(end.index + end[0].length)
  }
  return shown + rest
}

/**
 * A reason from the hub (a failure summary, an error's detail) as shown (D-131). The text is
 * bounded to 2,000 characters; each line loses control, bidi and zero-width characters
 * first, then its file paths (`redactPaths`); a known hub message ending in a path keeps only
 * its text before the colon. The lines are joined, whitespace collapsed, and the result cut
 * to `MAX_HUB_REASON_LENGTH`. Null when nothing is left.
 */
export function cleanHubReason(text: string): string | null {
  const bounded = text.slice(0, 2000)
  const lines = bounded.split(/[\r\n\u2028\u2029\u0085]+/).map((line) => {
    // Tabs and the like separate words: spaces, before invisible characters are removed.
    const visible = cleanDisplayText(line.replace(/[\t\v\f]/g, ' '), 2000).replace(/\s+/g, ' ')
    const known = KNOWN_PATH_MESSAGES.find((message) => visible.startsWith(`${message}:`))
    return known ?? redactPaths(visible)
  })
  const cleaned = lines.join(' ').replace(/\s+/g, ' ').trim()
  if (cleaned === '') return null
  return cleaned.length > MAX_HUB_REASON_LENGTH
    ? `${cleaned.slice(0, MAX_HUB_REASON_LENGTH - 1).trimEnd()}…`
    : cleaned
}

/** A config's `host` Dainamo reads at most (longer: not a host, so treated as remote). */
export const MAX_HUB_HOST_LENGTH = 255

/**
 * Where the hub forwards a config's chat (D-130): its proxy sends requests to the config's
 * `host` and port. `local` when that is the hub's own machine: a loopback address or name,
 * an empty host, or an unspecified address (`0.0.0.0`, `::`), which connect to the machine
 * itself. Anything else (a LAN address, a name, something unreadable) is `remote`, even when
 * it happens to be another address of the hub's machine. A hub that is itself off this
 * device makes every config remote (`modelPlaceOf`).
 */
export function hubUpstreamLocation(host: string): 'local' | 'remote' {
  if (host.length > MAX_HUB_HOST_LENGTH) return 'remote'
  let text = host.trim().toLowerCase()
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1)
  if (text === '' || text === '0.0.0.0' || text === '::') return 'local'
  if (text.includes(':')) return addressSpaceOfIp(text) === 'loopback' ? 'local' : 'remote'
  return addressSpaceOfHost(text) === 'loopback' ? 'local' : 'remote'
}

/** A config's name as shown: cleaned and bounded; the id when nothing is left. */
export function cleanHubConfigName(name: string, id: string): string {
  return cleanDisplayText(name.slice(0, 2000), MAX_HUB_CONFIG_NAME_LENGTH) || id.slice(0, 40)
}

/** The state's label in Settings and the picker. */
export function hubStateLabel(state: HubConfigState): string {
  switch (state) {
    case 'ready':
      return 'Ready'
    case 'loading':
      return 'Loading…'
    case 'unreachable':
      return 'Not responding'
    case 'stopped':
      return 'Stopped'
    case 'failed':
      return 'Failed'
  }
}

/** Whether a config's server is running (Stop and Restart apply). */
export function isHubRunning(state: HubConfigState): boolean {
  return state === 'ready' || state === 'loading' || state === 'unreachable'
}

/** How often an open status UI (the picker, a hub's card in Settings) re-reads the states. */
export const HUB_REFRESH_MS = 4000
/**
 * Re-reads an open status UI makes at most (about 5 minutes of reading): then it stops until
 * the user opens it again or clicks Refresh (D-131).
 */
export const HUB_REFRESH_MAX_READS = 75

/**
 * What an open status UI does at its next refresh tick (D-131): `read`; `pause` while its
 * window is not focused or the page is hidden (nothing is read, and nothing counts); or
 * `expire` after `HUB_REFRESH_MAX_READS` re-reads.
 */
export function hubRefreshStep(state: {
  readonly reads: number
  readonly focused: boolean
  readonly visible: boolean
}): 'read' | 'pause' | 'expire' {
  if (state.reads >= HUB_REFRESH_MAX_READS) return 'expire'
  return state.focused && state.visible ? 'read' : 'pause'
}

/**
 * The question asked before a start, a restart, or a stop while an answer streams (D-133).
 * `streaming`: main said an answer is streaming from the model.
 */
export function hubConfirmText(name: string, action: HubAction, streaming: boolean): string {
  switch (action) {
    case 'start':
      return `Start ${name}? This loads the model into memory or the GPU.`
    case 'restart':
      return streaming
        ? `An answer is streaming from ${name}. Restart it anyway? This reloads the model into memory or the GPU.`
        : `Restart ${name}? This reloads the model into memory or the GPU.`
    case 'stop':
      return `An answer is streaming from ${name}. Stop it anyway?`
  }
}

/** How long a confirmation main issued can be used, once (D-133). */
export const HUB_CONFIRMATION_TTL_MS = 60_000
/** A confirmation main issued: 32 lowercase hex characters. */
export const HUB_CONFIRMATION_PATTERN = /^[0-9a-f]{32}$/

/** What a renderer says after asking for a start, stop or restart that did not happen. */
export function hubControlProblem(
  result:
    | { readonly outcome: 'done' }
    | {
        readonly outcome: 'needs-confirmation'
        readonly confirmation: string
        readonly streaming: boolean
      }
    | { readonly outcome: 'too-soon' | 'missing' }
    | { readonly outcome: 'refused'; readonly reason: string | null }
    | { readonly outcome: 'error'; readonly message: string }
    | { readonly outcome: 'failed' },
): string | null {
  switch (result.outcome) {
    case 'done':
    case 'needs-confirmation':
      return null
    case 'too-soon':
      return 'Wait a moment, then try again.'
    case 'missing':
      return 'LLM Hub no longer has this model.'
    case 'refused':
      return result.reason === null ? 'LLM Hub refused.' : `LLM Hub refused: ${result.reason}`
    case 'error':
      return result.message
    case 'failed':
      return 'Dainamo could not ask LLM Hub.'
  }
}
