import type { ChromeBridge } from '@shared/bridge/chrome-bridge'

/**
 * The browser UI's preload API. Accessed through this module rather than a global `Window`
 * augmentation, because the chrome and internal apps share one TypeScript project but get
 * different bridges.
 */
function load(): ChromeBridge {
  const candidate = (window as unknown as { dainamo?: ChromeBridge }).dainamo
  if (candidate === undefined) throw new Error('Browser UI preload bridge is missing')
  return candidate
}

export const bridge: ChromeBridge = load()
