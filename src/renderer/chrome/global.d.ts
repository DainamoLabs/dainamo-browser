import type { ChromeBridge } from '@shared/bridge/chrome-bridge'

declare global {
  interface Window {
    readonly dainamo: ChromeBridge
  }
}
