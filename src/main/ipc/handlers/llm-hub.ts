import type { HubService } from '../../ai/llmhub/hub-service'
import { IpcRejection, type IpcRouter } from '../router'

export interface LlmHubHandlerDeps {
  readonly hub: HubService
}

/**
 * LLM Hub's status and controls (P2-5, D-131 to D-133). Settings (dainamo://settings) reads
 * and controls any configured hub; the browser UI's picker only enabled ones. The contract
 * restricts each channel to those surfaces and bounds every field; main then decides what
 * is sent to the hub: a start or restart only with a confirmation token main issued to this
 * sender, at most one action per config every 3 s (and one start per hub address), and
 * status reads reused for a second.
 */
export function registerLlmHubHandlers(router: IpcRouter, deps: LlmHubHandlerDeps): void {
  const { hub } = deps

  router.handle('ai:hub-status', async ({ id }) => {
    const result = await hub.status(id, 'any')
    if (result === null) throw new IpcRejection('invalid-request', 'no such LLM Hub')
    return result
  })

  router.handle('ai:hub-status-all', async () => ({ hubs: [...(await hub.statusOfEnabled())] }))

  router.handle(
    'ai:hub-control',
    async ({ id, configId, action, confirmation }, { surface, senderId }) => {
      // The picker may control only hubs it can list (enabled ones); Settings any.
      const scope = surface.kind === 'internal' ? 'any' : 'enabled'
      const result = await hub.control({
        providerId: id,
        configId,
        action,
        confirmation,
        scope,
        senderId,
      })
      if (result === null) throw new IpcRejection('invalid-request', 'no such LLM Hub')
      return result
    },
  )

  router.handle('ai:hub-cancel-wait', ({ id, configId }) => {
    hub.cancelWait(id, configId)
  })
}
