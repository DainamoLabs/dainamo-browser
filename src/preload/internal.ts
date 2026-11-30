import { contextBridge } from 'electron'
import type { InternalBridge } from '@shared/bridge/internal-bridge'
import { INTERNAL_SCHEME } from '@shared/internal-url'
import { invoke } from './ipc-client'

/**
 * Preload for tab webContents. Web content gets nothing. On dainamo:// pages it exposes the
 * internal-page API; the main process still verifies the sender of every call
 * (docs/security.md, "IPC"), so this check only narrows what pages can see.
 */
if (window.location.protocol === `${INTERNAL_SCHEME}:`) {
  const bridge: InternalBridge = Object.freeze({
    app: Object.freeze({
      getInfo: () => invoke('app:get-info'),
    }),
  })
  contextBridge.exposeInMainWorld('dainamo', bridge)
}
