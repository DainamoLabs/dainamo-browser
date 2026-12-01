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

export function reloadTab(tabId: TabId, options?: { readonly bypassCache?: boolean }): void {
  bridge.tabs.reload(tabId, options).catch(report('reload', tabId))
}

export function stopTab(tabId: TabId): void {
  bridge.tabs.stop(tabId).catch(report('stop', tabId))
}

export function goBack(tabId: TabId): void {
  bridge.tabs.goBack(tabId).catch(report('goBack', tabId))
}

export function goForward(tabId: TabId): void {
  bridge.tabs.goForward(tabId).catch(report('goForward', tabId))
}

export function resolveExternalRequest(tabId: TabId, requestId: number, allow: boolean): void {
  bridge.tabs
    .resolveExternalRequest(tabId, requestId, allow)
    .catch(report(allow ? 'allow external request' : 'deny external request', tabId))
}

export function setTabMuted(tabId: TabId, muted: boolean): void {
  bridge.tabs.setMuted(tabId, muted).catch(report(muted ? 'mute' : 'unmute', tabId))
}

export function showTabContextMenu(tabId: TabId): void {
  bridge.tabs.showContextMenu(tabId).catch(report('show tab menu', tabId))
}
