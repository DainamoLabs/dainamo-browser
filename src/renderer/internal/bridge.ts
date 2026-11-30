import type { InternalBridge } from '@shared/bridge/internal-bridge'

/** The internal-page preload API; present only on dainamo:// pages. */
export const bridge: InternalBridge | undefined = (
  window as unknown as { dainamo?: InternalBridge }
).dainamo
