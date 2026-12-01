import { contextBridge } from 'electron'
import type { SuggestionsBridge } from '@shared/bridge/suggestions-bridge'
import { invoke, subscribe } from './ipc-client'

// The address-bar dropdown overlay (D-040). Main checks every call comes from a registered
// overlay view on the browser UI's origin.
const bridge: SuggestionsBridge = Object.freeze({
  overlay: Object.freeze({
    getState: () => invoke('suggestions:overlay-get-state'),
    onStateChanged: (listener: Parameters<SuggestionsBridge['overlay']['onStateChanged']>[0]) =>
      subscribe('suggestions:overlay-state', listener),
    pointer: (requestId: number, index: number, action: 'open' | 'remove') =>
      invoke('suggestions:overlay-pointer', { requestId, index, action }),
  }),
})

contextBridge.exposeInMainWorld('dainamo', bridge)
