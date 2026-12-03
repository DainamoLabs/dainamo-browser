import { create } from 'zustand'
import type { HubChangedEvent, HubControlResponse } from '@shared/ipc/contract'
import type { HubAction, HubConfigView } from '@shared/llm-hub'
import { bridge } from '../bridge'

interface HubStore {
  /** Known config states, by provider id, then config id (a read or an event). */
  readonly configs: ReadonlyMap<string, ReadonlyMap<string, HubConfigView>>
}

/**
 * The LLM Hub states the picker and the sidebar show (P2-5). They are read only while the
 * picker is open (`readHubStatus`) and updated by main's events after a start, stop or
 * restart (and during the wait after a start, D-132). Nothing here polls on its own.
 */
export const useHub = create<HubStore>(() => ({ configs: new Map() }))

const log = (what: string, error: unknown) => {
  console.error(`[hub] ${what}`, error)
}

export function hubConfigOf(
  configs: HubStore['configs'],
  providerId: string,
  modelId: string,
): HubConfigView | undefined {
  return configs.get(providerId)?.get(modelId)
}

function merge(providerId: string, config: HubConfigView): void {
  useHub.setState((state) => {
    const next = new Map(state.configs)
    const ofProvider = new Map(next.get(providerId) ?? [])
    ofProvider.set(config.id, config)
    next.set(providerId, ofProvider)
    return { configs: next }
  })
}

let reading: Promise<void> | null = null

/** Reads every enabled hub's states (the picker is open). Concurrent calls share one. */
export function readHubStatus(): Promise<void> {
  reading ??= bridge.ai
    .hubStatus()
    .then(({ hubs }) => {
      const next = new Map<string, ReadonlyMap<string, HubConfigView>>()
      for (const { providerId, result } of hubs) {
        if (result.outcome !== 'ok') continue
        next.set(providerId, new Map(result.configs.map((config) => [config.id, config])))
      }
      useHub.setState({ configs: next })
    })
    .catch((error: unknown) => {
      log('could not read the LLM Hub states', error)
    })
    .finally(() => {
      reading = null
    })
  return reading
}

/** Main's report of a change it made (a start, a stop, a wait's step or end). */
export function applyHubChange(change: HubChangedEvent): void {
  merge(change.providerId, change.config)
}

/** Providers changed: the states shown may belong to another hub. */
export function forgetHubStates(): void {
  useHub.setState({ configs: new Map() })
}

/**
 * Asks a hub to start, stop or restart a config; the result's state is shown at once.
 * `confirmation`: the token of the `needs-confirmation` answer the user confirmed, or null.
 */
export async function controlHub(
  providerId: string,
  configId: string,
  action: HubAction,
  confirmation: string | null,
): Promise<HubControlResponse | { readonly outcome: 'failed' }> {
  try {
    const result = await bridge.ai.hubControl(providerId, configId, action, confirmation)
    if (result.outcome === 'done') merge(providerId, result.config)
    return result
  } catch (error) {
    log('could not ask LLM Hub', error)
    return { outcome: 'failed' }
  }
}

export function cancelHubWait(providerId: string, configId: string): void {
  bridge.ai.hubCancelWait(providerId, configId).catch((error: unknown) => {
    log('could not stop waiting', error)
  })
}
