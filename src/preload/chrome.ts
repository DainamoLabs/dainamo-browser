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
})

contextBridge.exposeInMainWorld('dainamo', bridge)
