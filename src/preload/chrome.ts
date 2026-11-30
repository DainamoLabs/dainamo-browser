import { contextBridge } from 'electron'
import type { ChromeBridge, Platform } from '@shared/bridge/chrome-bridge'

function toPlatform(value: string): Platform {
  if (value === 'darwin' || value === 'win32' || value === 'linux') return value
  throw new Error(`Unsupported platform: ${value}`)
}

const bridge: ChromeBridge = Object.freeze({
  platform: toPlatform(process.platform),
  versions: Object.freeze({
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  }),
})

contextBridge.exposeInMainWorld('dainamo', bridge)
