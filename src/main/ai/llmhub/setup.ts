import type { IpcRouter } from '../../ipc/router'
import { registerLlmHubHandlers } from '../../ipc/handlers/llm-hub'
import type { Logger } from '../../logging'
import type { ModelRegistryService } from '../model-registry'
import type { ModelSelection } from '../model-registry-types'
import { createHubService, type HubChange, type HubService } from './hub-service'

export interface LlmHubSetupDeps {
  readonly router: IpcRouter
  /** P2-1's registry: hubs are providers of kind `llmhub` (D-130). */
  readonly registry: ModelRegistryService
  /** Whether an answer streams from a model in some window (the chat, P2-2). */
  readonly isStreamingFrom: (selection: ModelSelection) => boolean
  /** Sends a config's new state to every browser UI and dainamo://settings page. */
  readonly emit: (change: HubChange) => void
  readonly log: Logger
}

export interface LlmHubFeature {
  readonly service: HubService
  dispose(): void
}

/**
 * LLM Hub's status and controls (P2-5, D-130 to D-133). Its chat and model listing are
 * P2-1's adapter path (`createAdapter`); this adds the hub's own IPC: states, start, stop and
 * restart, and the bounded wait after a start.
 */
export function setupLlmHub(deps: LlmHubSetupDeps): LlmHubFeature {
  const service = createHubService({
    registry: deps.registry,
    isStreamingFrom: deps.isStreamingFrom,
    emit: deps.emit,
    log: deps.log,
  })
  registerLlmHubHandlers(deps.router, { hub: service })
  return {
    service,
    dispose() {
      service.dispose()
    },
  }
}
