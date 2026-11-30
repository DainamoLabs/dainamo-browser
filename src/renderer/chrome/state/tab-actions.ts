import type { TabId } from '@shared/ipc/contract'
import { bridge } from '../bridge'

/**
 * Fire-and-forget tab intents for event handlers. The main process answers with a new
 * snapshot; failures are logged with context here, never dropped.
 */
function report(action: string, tabId: TabId | null) {
  return (error: unknown) => {
    console.error(`[tabs] ${action} failed`, tabId === null ? {} : { tabId }, error)
  }
}

export function createTab(): void {
  bridge.tabs.create().catch(report('create', null))
}

export function activateTab(tabId: TabId): void {
  bridge.tabs.activate(tabId).catch(report('activate', tabId))
}

export function closeTab(tabId: TabId): void {
  bridge.tabs.close(tabId).catch(report('close', tabId))
}

export function reloadTab(tabId: TabId): void {
  bridge.tabs.reload(tabId).catch(report('reload', tabId))
}
