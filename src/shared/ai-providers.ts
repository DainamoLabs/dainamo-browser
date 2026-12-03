import { addressSpaceOfHost } from './security/local-network'

/**
 * Model providers (P2-1, D-110 to D-114): the kinds a user can add, their presets, and the
 * endpoint policy main enforces and the settings page explains. Pure, Electron-free.
 */

export const PROVIDER_KINDS = [
  'ollama',
  'lmstudio',
  'llamacpp',
  'llmhub',
  'openai-compatible',
  'openai',
  'anthropic',
  'gemini',
] as const

export type ProviderKind = (typeof PROVIDER_KINDS)[number]

/** The wire format a kind speaks (one adapter each, D-111). */
export type ProviderWire = 'ollama' | 'openai' | 'anthropic' | 'gemini' | 'llmhub'

export interface ProviderPreset {
  readonly kind: ProviderKind
  /** The name a new provider of this kind gets (the user can rename it). */
  readonly label: string
  readonly wire: ProviderWire
  readonly defaultBaseUrl: string
  /**
   * Whether the user may change the address. The cloud providers' addresses are fixed, so a
   * key entered for one is only ever sent to that company (D-112).
   */
  readonly baseUrlEditable: boolean
  /** Whether requests need an API key (`optional`: sent if one is set). */
  readonly apiKey: 'required' | 'optional' | 'none'
  /** One line for the add dialog. */
  readonly description: string
}

export const PROVIDER_PRESETS: Readonly<Record<ProviderKind, ProviderPreset>> = {
  ollama: {
    kind: 'ollama',
    label: 'Ollama',
    wire: 'ollama',
    defaultBaseUrl: 'http://127.0.0.1:11434',
    baseUrlEditable: true,
    apiKey: 'none',
    description: 'Models running in Ollama on this device or your network.',
  },
  lmstudio: {
    kind: 'lmstudio',
    label: 'LM Studio',
    wire: 'openai',
    defaultBaseUrl: 'http://127.0.0.1:1234/v1',
    baseUrlEditable: true,
    apiKey: 'optional',
    description: "Models loaded in LM Studio's local server.",
  },
  llamacpp: {
    kind: 'llamacpp',
    label: 'llama.cpp',
    wire: 'openai',
    // llama-server's documented default port (older builds and many guides use 8080).
    defaultBaseUrl: 'http://127.0.0.1:9931/v1',
    baseUrlEditable: true,
    apiKey: 'optional',
    description: 'A llama.cpp server (llama-server).',
  },
  llmhub: {
    kind: 'llmhub',
    label: 'LLM Hub',
    // LLM Hub's API (P2-5, D-130): its configs are the models, chat goes through its
    // per-config OpenAI-compatible proxy. It has no authentication: keep it on loopback.
    wire: 'llmhub',
    defaultBaseUrl: 'http://127.0.0.1:8005',
    baseUrlEditable: true,
    apiKey: 'none',
    description: 'llama.cpp servers managed by LLM Hub: start and stop them from Dainamo.',
  },
  'openai-compatible': {
    kind: 'openai-compatible',
    label: 'OpenAI-compatible',
    wire: 'openai',
    defaultBaseUrl: '',
    baseUrlEditable: true,
    apiKey: 'optional',
    description: 'Any server with an OpenAI-style /chat/completions endpoint.',
  },
  openai: {
    kind: 'openai',
    label: 'OpenAI',
    wire: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    baseUrlEditable: false,
    apiKey: 'required',
    description: 'GPT models with your OpenAI API key.',
  },
  anthropic: {
    kind: 'anthropic',
    label: 'Anthropic',
    wire: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    baseUrlEditable: false,
    apiKey: 'required',
    description: 'Claude models with your Anthropic API key.',
  },
  gemini: {
    kind: 'gemini',
    label: 'Google Gemini',
    wire: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    baseUrlEditable: false,
    apiKey: 'required',
    description: 'Gemini models with your Google AI Studio API key.',
  },
}

/** Providers a profile can hold. */
export const MAX_PROVIDERS = 32
export const MAX_PROVIDER_NAME_LENGTH = 64
export const MAX_BASE_URL_LENGTH = 512
export const MAX_API_KEY_LENGTH = 1024
/** Model ids (`llama3.2:3b`, `claude-opus-5-5`, `models/…` stripped) and display names. */
export const MAX_MODEL_ID_LENGTH = 256
/** Models listed per provider at most; longer lists are cut. */
export const MAX_MODELS_PER_PROVIDER = 1000
/** Provider ids main generates: the kind, a dash, 12 hex digits. */
export const PROVIDER_ID_PATTERN = /^[a-z][a-z-]{1,30}-[0-9a-f]{12}$/

/** Where an endpoint is: this device, the local network, or the internet. */
export type EndpointNetwork = 'this-device' | 'local-network' | 'internet'

export type EndpointCheck =
  | { readonly ok: true; readonly url: string; readonly network: EndpointNetwork }
  | {
      readonly ok: false
      readonly reason:
        | 'invalid'
        /** Not http(s), or carries a user name or password, a query or a fragment. */
        | 'unsupported'
        /** Plain http to the internet: refused (keys and conversations would travel in clear). */
        | 'insecure'
        /** Plain http on the local network: allowed only once the user confirmed. */
        | 'needs-confirmation'
    }

/**
 * Checks a provider's base URL (D-112): `https:` anywhere; `http:` only to this device
 * (loopback), or to the local network once the user confirmed plain http there. No
 * credentials, query or fragment. The result is normalised (no trailing slash).
 */
export function checkEndpoint(
  input: string,
  options: { readonly allowPrivateHttp: boolean },
): EndpointCheck {
  if (input.length === 0 || input.length > MAX_BASE_URL_LENGTH)
    return { ok: false, reason: 'invalid' }
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    return { ok: false, reason: 'invalid' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, reason: 'unsupported' }
  }
  if (url.hostname === '') return { ok: false, reason: 'invalid' }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    return { ok: false, reason: 'unsupported' }
  }
  // `new URL` keeps a lone "?" or "#" out of search/hash: refuse those too.
  if (/[?#]/.test(input)) return { ok: false, reason: 'unsupported' }
  const network = endpointNetworkOfHost(url.hostname)
  if (url.protocol === 'http:') {
    if (network === 'internet') return { ok: false, reason: 'insecure' }
    if (network === 'local-network' && !options.allowPrivateHttp) {
      return { ok: false, reason: 'needs-confirmation' }
    }
  }
  const path = url.pathname.replace(/\/+$/, '')
  const normalised = `${url.protocol}//${url.host}${path}`
  if (normalised.length > MAX_BASE_URL_LENGTH) return { ok: false, reason: 'invalid' }
  return { ok: true, url: normalised, network }
}

/** The network of a host as `URL.hostname` gives it (judged by name, never resolved). */
export function endpointNetworkOfHost(hostname: string): EndpointNetwork {
  switch (addressSpaceOfHost(hostname)) {
    case 'loopback':
      return 'this-device'
    case 'local':
      return 'local-network'
    case 'public':
      return 'internet'
  }
}

/** The network of a normalised base URL; `internet` if it cannot be parsed. */
export function endpointNetworkOf(baseUrl: string): EndpointNetwork {
  try {
    return endpointNetworkOfHost(new URL(baseUrl).hostname)
  } catch {
    return 'internet'
  }
}

/** The origin of a base URL (keys are bound to it, D-112); null if it cannot be parsed. */
export function endpointOriginOf(baseUrl: string): string | null {
  try {
    return new URL(baseUrl).origin
  } catch {
    return null
  }
}

/**
 * Whether `key` can be an API key: printable ASCII without spaces (it travels in an HTTP
 * header, so no line breaks), within bounds.
 */
export function isApiKeyShaped(key: string): boolean {
  return key.length > 0 && key.length <= MAX_API_KEY_LENGTH && /^[\x21-\x7e]+$/.test(key)
}

/** Shown instead of a key: its last four characters, only for keys long enough to spare them. */
export function apiKeyHintOf(key: string): string | null {
  return key.length >= 20 ? key.slice(-4) : null
}

/** Control, bidi-control, zero-width and soft-hyphen characters (they can disguise text). */
const INVISIBLE =
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

const HAS_INVISIBLE = new RegExp(INVISIBLE.source)

/** Removes control, bidi and zero-width characters, trims and bounds; for shown names. */
export function cleanDisplayText(text: string, maxLength: number): string {
  return text.replace(INVISIBLE, '').trim().slice(0, maxLength)
}

/** A provider name as kept and shown. */
export function cleanProviderName(name: string): string {
  return cleanDisplayText(name, MAX_PROVIDER_NAME_LENGTH)
}

/**
 * Whether `id` is a model id main accepts (from a provider or over IPC): bounded, without
 * control, bidi or zero-width characters (ids are shown, and must not disguise themselves).
 */
export function isModelId(id: string): boolean {
  return id.length > 0 && id.length <= MAX_MODEL_ID_LENGTH && !HAS_INVISIBLE.test(id)
}
