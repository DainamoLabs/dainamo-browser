import type { ChromeBridge } from '../../src/shared/bridge/chrome-bridge'

declare global {
  interface Window {
    readonly dainamo: ChromeBridge
  }
}
