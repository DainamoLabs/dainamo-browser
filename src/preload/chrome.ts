import { contextBridge } from 'electron'
import type { ChromeBridge } from '@shared/bridge/chrome-bridge'
import { parsePlatform } from '@shared/platform'
import { invoke, subscribe } from './ipc-client'

const bridge: ChromeBridge = Object.freeze({
  platform: parsePlatform(process.platform),
  versions: Object.freeze({
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  }),
  app: Object.freeze({
    getInfo: () => invoke('app:get-info'),
  }),
  window: Object.freeze({
    getState: () => invoke('window:get-state'),
    onStateChanged: (listener: Parameters<ChromeBridge['window']['onStateChanged']>[0]) =>
      subscribe('window:state-changed', listener),
  }),
  tabs: Object.freeze({
    getState: () => invoke('tabs:get-state'),
    create: (options?: { readonly url?: string; readonly active?: boolean }) =>
      invoke('tabs:create', options === undefined ? undefined : { ...options }),
    activate: (tabId: number) => invoke('tabs:activate', { tabId }),
    close: (tabId: number) => invoke('tabs:close', { tabId }),
    reload: (tabId: number) => invoke('tabs:reload', { tabId }),
    move: (tabId: number, toIndex: number) => invoke('tabs:move', { tabId, toIndex }),
    onStateChanged: (listener: Parameters<ChromeBridge['tabs']['onStateChanged']>[0]) =>
      subscribe('tabs:state-changed', listener),
  }),
  layout: Object.freeze({
    setContentInsets: (insets: Parameters<ChromeBridge['layout']['setContentInsets']>[0]) =>
      invoke('layout:set-content-insets', { ...insets }),
  }),
})

contextBridge.exposeInMainWorld('dainamo', bridge)
