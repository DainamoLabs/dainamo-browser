import {
  checkEndpoint,
  PROVIDER_PRESETS,
  type EndpointCheck,
  type EndpointNetwork,
  type ProviderKind,
} from '@shared/ai-providers'
import type { ProviderView, ProvidersState } from '@shared/ipc/contract'

/** Copy for Settings → AI (P2-1). Pure, so it is unit-tested. */

export const NETWORK_LABELS: Readonly<Record<EndpointNetwork, string>> = {
  'this-device': 'This device',
  'local-network': 'Local network',
  internet: 'Remote',
}

/** Where a provider's requests go, in one sentence. */
export function destinationText(
  provider: Pick<ProviderView, 'network' | 'kind' | 'baseUrl'>,
): string {
  switch (provider.network) {
    case 'this-device':
      return 'Runs on this device: conversations stay on it.'
    case 'local-network':
      return provider.baseUrl.startsWith('http:')
        ? 'Runs on another device on your network: conversations travel there unencrypted (http).'
        : 'Runs on another device on your network: conversations are sent there.'
    case 'internet': {
      const preset = PROVIDER_PRESETS[provider.kind]
      return preset.baseUrlEditable
        ? `Conversations you send are sent to ${hostOf(provider.baseUrl)} over the internet.`
        : `Conversations you send are sent to ${preset.label} under its terms and privacy policy.`
    }
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export type EndpointProblem = Extract<EndpointCheck, { ok: false }>['reason']

export const ENDPOINT_PROBLEMS: Readonly<Record<EndpointProblem, string>> = {
  invalid: 'Enter an address like http://127.0.0.1:11434 or https://models.example.com/v1.',
  unsupported:
    'Use an http or https address without a user name, password, query (?…) or fragment (#…).',
  insecure:
    'Remote providers need https: over plain http, your conversations and key would travel unencrypted.',
  'needs-confirmation':
    'This address is on your local network over plain http. Confirm below to use it anyway.',
}

/** What the address field says about the address being typed; null when it is fine as is. */
export function endpointHint(
  input: string,
  allowPrivateHttp: boolean,
): { readonly problem: EndpointProblem | null; readonly network: EndpointNetwork | null } {
  if (input.trim() === '') return { problem: null, network: null }
  const checked = checkEndpoint(input, { allowPrivateHttp })
  if (checked.ok) return { problem: null, network: checked.network }
  return { problem: checked.reason, network: null }
}

/** The key's status line. */
export function keyStatusText(provider: Pick<ProviderView, 'hasKey' | 'keyHint' | 'kind'>): string {
  const mode = PROVIDER_PRESETS[provider.kind].apiKey
  if (mode === 'none') return 'No API key needed'
  if (provider.hasKey) {
    return provider.keyHint === null
      ? 'API key saved'
      : `API key saved (ends in ${provider.keyHint})`
  }
  return mode === 'required' ? 'No API key yet: required' : 'No API key (optional)'
}

export function keyStorageText(state: ProvidersState['keyStorage']): string | null {
  if (state.available) return null
  return state.reason === 'no-keyring'
    ? 'API keys cannot be saved: this system has no keyring (such as GNOME Keyring or KWallet) to encrypt them with. Local providers without keys still work.'
    : 'API keys cannot be saved: the system refused to encrypt them. Local providers without keys still work.'
}

export const SET_KEY_ERRORS = {
  missing: 'This provider no longer exists.',
  'not-needed': 'This provider does not use an API key.',
  invalid: 'That does not look like an API key (no spaces or line breaks).',
  'no-keyring': 'The key was not saved: this system has no keyring to encrypt it with.',
  unavailable: 'The key was not saved: the system refused to encrypt it.',
} as const

/** The default model, in words. */
export function defaultModelText(state: ProvidersState): string | null {
  const selection = state.defaultModel
  if (selection === null) return null
  const provider = state.providers.find((candidate) => candidate.id === selection.providerId)
  return provider === undefined ? selection.modelId : `${selection.modelId} · ${provider.name}`
}

export function presetOf(kind: ProviderKind) {
  return PROVIDER_PRESETS[kind]
}
