import type { ProviderLocation } from '@core/ai/types'
import {
  apiKeyHintOf,
  checkEndpoint,
  cleanProviderName,
  endpointNetworkOf,
  endpointOriginOf,
  isApiKeyShaped,
  isModelId,
  MAX_PROVIDERS,
  PROVIDER_KINDS,
  PROVIDER_PRESETS,
  type EndpointCheck,
  type EndpointNetwork,
  type ProviderKind,
} from '@shared/ai-providers'
import type { Logger } from '../logging'
import type { CipherAvailability, LoginCipher } from '../passwords/login-cipher'
import type { AiProviderRepository, AiProviderRow } from '../storage/ai-provider-repository'
import { providerError } from './provider-errors'

/** A provider as main uses it: what is stored, plus where it is. Never its key. */
export interface ProviderConfig {
  readonly id: string
  readonly kind: ProviderKind
  readonly name: string
  /** The address requests go to (a cloud kind's fixed address, whatever is stored). */
  readonly baseUrl: string
  readonly enabled: boolean
  readonly allowPrivateHttp: boolean
  readonly defaultModel: string | null
  readonly isDefault: boolean
  readonly hasKey: boolean
  readonly keyHint: string | null
  readonly network: EndpointNetwork
  /** `local` only for this device: anything on the network counts as remote (D-110). */
  readonly location: ProviderLocation
  /** Bumped whenever the address, the key or the enabled state changes. */
  readonly revision: number
}

export type EndpointProblem = Extract<EndpointCheck, { ok: false }>['reason']

export type AddProviderOutcome =
  | { readonly outcome: 'added'; readonly provider: ProviderConfig }
  | { readonly outcome: 'invalid-url'; readonly reason: EndpointProblem }
  | { readonly outcome: 'too-many' }

export type UpdateProviderOutcome =
  | { readonly outcome: 'updated'; readonly provider: ProviderConfig; readonly keyRemoved: boolean }
  | { readonly outcome: 'invalid-url'; readonly reason: EndpointProblem }
  | { readonly outcome: 'missing' }

export type SetKeyOutcome =
  | { readonly outcome: 'saved' }
  | { readonly outcome: 'missing' }
  | { readonly outcome: 'not-needed' }
  | { readonly outcome: 'invalid' }
  | { readonly outcome: 'unavailable'; readonly reason: 'no-keyring' | 'unavailable' }

export interface ProviderStore {
  /** Every configured provider, in the user's order. */
  list(): readonly ProviderConfig[]
  get(id: string): ProviderConfig | undefined
  add(input: {
    readonly kind: ProviderKind
    readonly name?: string
    readonly baseUrl?: string
    readonly allowPrivateHttp: boolean
  }): Promise<AddProviderOutcome>
  update(
    id: string,
    changes: {
      readonly name?: string
      readonly baseUrl?: string
      readonly enabled?: boolean
      readonly allowPrivateHttp?: boolean
    },
  ): Promise<UpdateProviderOutcome>
  remove(id: string): Promise<boolean>
  setKey(id: string, key: string): Promise<SetKeyOutcome>
  clearKey(id: string): Promise<boolean>
  /**
   * The provider's key, decrypted for one request, or null if none is set. `origin` is the
   * origin the caller will send it to (its adapter's address): a key stored for another
   * origin, or for another than the provider's current address, is never returned (D-112).
   */
  apiKey(id: string, origin: string | null): Promise<string | null>
  /** Makes a provider's model the default (it becomes that provider's model too); null: none. */
  setDefaultModel(
    selection: { readonly providerId: string; readonly modelId: string } | null,
  ): Promise<boolean>
  /** Whether keys can be stored here (D17's cipher rules: Linux needs a real keyring). */
  keyStorage(): Promise<CipherAvailability>
  /** Called after every change (providers, keys, the default). Returns an unsubscribe. */
  onChange(listener: () => void): () => void
}

export interface ProviderStoreDeps {
  readonly repository: AiProviderRepository
  readonly cipher: LoginCipher
  /** The address of a kind whose address is fixed (its preset; e2e may redirect it, D-114). */
  readonly fixedBaseUrl: (kind: ProviderKind) => string
  readonly newId: (kind: ProviderKind) => string
  readonly now: () => number
  readonly log: Pick<Logger, 'info' | 'warn' | 'error'>
}

/** A URL's host (name and port), lower-cased; null if it cannot be parsed. */
const hostOfUrl = (url: string): string | null => {
  try {
    return new URL(url.trim()).host
  } catch {
    return null
  }
}

const isKind = (kind: string): kind is ProviderKind =>
  (PROVIDER_KINDS as readonly string[]).includes(kind)

/**
 * Model provider configurations and their API keys (P2-1, D-112), loaded once and kept in
 * memory; every write goes to the profile first. Keys are encrypted with the password
 * manager's cipher (safeStorage, Linux refused without a keyring), bound to the origin they
 * were entered for, and deleted with `secure_delete` when replaced, cleared, re-pointed or
 * removed. Nothing here contacts a provider.
 */
export async function createProviderStore(deps: ProviderStoreDeps): Promise<ProviderStore> {
  const { repository, cipher, log } = deps
  const listeners = new Set<() => void>()
  const revisions = new Map<string, number>()
  let configs: ProviderConfig[] = []

  const bump = (id: string) => {
    revisions.set(id, (revisions.get(id) ?? 0) + 1)
  }

  const configOf = (row: AiProviderRow): ProviderConfig | null => {
    if (!isKind(row.kind)) return null
    const preset = PROVIDER_PRESETS[row.kind]
    const baseUrl = preset.baseUrlEditable ? row.baseUrl : deps.fixedBaseUrl(row.kind)
    // A cloud kind is on the internet even when e2e redirects it to a fixture (D-114).
    const network = endpointNetworkOf(preset.baseUrlEditable ? baseUrl : preset.defaultBaseUrl)
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      baseUrl,
      enabled: row.enabled,
      allowPrivateHttp: row.allowPrivateHttp,
      defaultModel: row.defaultModel,
      isDefault: row.isDefault,
      hasKey: row.hasKey,
      keyHint: row.keyHint,
      network,
      location: network === 'this-device' ? 'local' : 'remote',
      revision: revisions.get(row.id) ?? 0,
    }
  }

  const reload = async () => {
    const rows = await repository.all()
    configs = rows.flatMap((row) => {
      const config = configOf(row)
      if (config === null) log.warn('ignoring a model provider of an unknown kind', { id: row.id })
      return config ?? []
    })
  }

  const changed = async () => {
    await reload()
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        log.error('a model provider listener failed', { error })
      }
    }
  }

  await reload()

  const get = (id: string) => configs.find((config) => config.id === id)

  return {
    list: () => configs,
    get,

    async add(input) {
      if (configs.length >= MAX_PROVIDERS) return { outcome: 'too-many' }
      const preset = PROVIDER_PRESETS[input.kind]
      const requested = preset.baseUrlEditable
        ? (input.baseUrl ?? preset.defaultBaseUrl)
        : deps.fixedBaseUrl(input.kind)
      const checked = checkEndpoint(requested, { allowPrivateHttp: input.allowPrivateHttp })
      if (!checked.ok) return { outcome: 'invalid-url', reason: checked.reason }
      const name = cleanProviderName(input.name ?? '') || preset.label
      const id = deps.newId(input.kind)
      await repository.insert({
        id,
        kind: input.kind,
        name,
        baseUrl: checked.url,
        allowPrivateHttp: checked.network === 'local-network' && input.allowPrivateHttp,
        at: deps.now(),
      })
      log.info('added a model provider', {
        id,
        kind: input.kind,
        network: preset.baseUrlEditable ? checked.network : 'internet',
      })
      await changed()
      const provider = get(id)
      if (provider === undefined) throw new Error('the added provider is missing')
      return { outcome: 'added', provider }
    },

    async update(id, changes) {
      const current = get(id)
      if (current === undefined) return { outcome: 'missing' }
      const preset = PROVIDER_PRESETS[current.kind]
      let baseUrl: string | undefined
      let allowPrivateHttp = changes.allowPrivateHttp
      if (
        preset.baseUrlEditable &&
        (changes.baseUrl !== undefined || changes.allowPrivateHttp !== undefined)
      ) {
        // A confirmation of plain http is for one host: a new host must be confirmed again.
        const hostChanged =
          changes.baseUrl !== undefined && hostOfUrl(changes.baseUrl) !== hostOfUrl(current.baseUrl)
        allowPrivateHttp = changes.allowPrivateHttp ?? (hostChanged ? false : undefined)
        const checked = checkEndpoint(changes.baseUrl ?? current.baseUrl, {
          allowPrivateHttp: allowPrivateHttp ?? current.allowPrivateHttp,
        })
        if (!checked.ok) return { outcome: 'invalid-url', reason: checked.reason }
        baseUrl = checked.url
        allowPrivateHttp =
          checked.network === 'local-network' && (allowPrivateHttp ?? current.allowPrivateHttp)
      }
      // A key is bound to the origin it was entered for: another origin drops it (D-112).
      const movesOrigin =
        baseUrl !== undefined && endpointOriginOf(baseUrl) !== endpointOriginOf(current.baseUrl)
      const dropKey = movesOrigin && current.hasKey
      const name =
        changes.name === undefined ? undefined : cleanProviderName(changes.name) || preset.label
      const updated = await repository.update(
        id,
        {
          ...(name !== undefined && { name }),
          ...(baseUrl !== undefined && { baseUrl }),
          ...(changes.enabled !== undefined && { enabled: changes.enabled }),
          ...(allowPrivateHttp !== undefined && { allowPrivateHttp }),
        },
        deps.now(),
        dropKey,
      )
      if (!updated) return { outcome: 'missing' }
      if (baseUrl !== undefined || changes.enabled !== undefined || dropKey) bump(id)
      log.info('changed a model provider', {
        id,
        address: baseUrl !== undefined && baseUrl !== current.baseUrl,
        enabled: changes.enabled,
        keyRemoved: dropKey,
      })
      await changed()
      const provider = get(id)
      if (provider === undefined) return { outcome: 'missing' }
      return { outcome: 'updated', provider, keyRemoved: dropKey }
    },

    async remove(id) {
      const removed = await repository.remove(id)
      if (!removed) return false
      bump(id)
      log.info('removed a model provider', { id })
      await changed()
      return true
    },

    async setKey(id, key) {
      const current = get(id)
      if (current === undefined) return { outcome: 'missing' }
      if (PROVIDER_PRESETS[current.kind].apiKey === 'none') return { outcome: 'not-needed' }
      if (!isApiKeyShaped(key)) return { outcome: 'invalid' }
      const origin = endpointOriginOf(current.baseUrl)
      if (origin === null) return { outcome: 'missing' }
      const availability = await cipher.availability()
      if (!availability.available) {
        log.warn('cannot store an API key: no secure key storage', {
          reason: availability.reason,
          backend: availability.backend,
          encryptionTag: availability.encryptionTag,
        })
        return { outcome: 'unavailable', reason: availability.reason }
      }
      const encrypted = await cipher.encrypt(key)
      const stored = await repository.setKey(
        id,
        { encrypted, origin, hint: apiKeyHintOf(key) },
        deps.now(),
      )
      if (!stored) return { outcome: 'missing' }
      bump(id)
      log.info('stored an API key', { id })
      await changed()
      return { outcome: 'saved' }
    },

    async clearKey(id) {
      const cleared = await repository.clearKey(id)
      if (!cleared) return false
      bump(id)
      log.info('deleted an API key', { id })
      await changed()
      return true
    },

    async apiKey(id, origin) {
      const current = get(id)
      if (!current?.hasKey) return null
      const stored = await repository.key(id)
      if (stored === undefined) return null
      if (stored.origin !== origin || stored.origin !== endpointOriginOf(current.baseUrl)) {
        log.warn('not using an API key stored for another address', { id })
        return null
      }
      try {
        return await cipher.decrypt(stored.encrypted)
      } catch (error) {
        log.warn('could not decrypt an API key', {
          id,
          error: error instanceof Error ? error.name : 'unknown',
        })
        throw providerError('unauthorized', current.name, 'key-unreadable')
      }
    },

    async setDefaultModel(selection) {
      if (selection === null) {
        await repository.setDefaultModel(null, deps.now())
        log.info('cleared the default model')
        await changed()
        return true
      }
      if (get(selection.providerId) === undefined || !isModelId(selection.modelId)) return false
      // Exactly one default: every other provider's model is cleared in the same write.
      const updated = await repository.setDefaultModel(
        { id: selection.providerId, model: selection.modelId },
        deps.now(),
      )
      if (!updated) return false
      log.info('chose the default model', { providerId: selection.providerId })
      await changed()
      return true
    },

    keyStorage: () => cipher.availability(),

    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
