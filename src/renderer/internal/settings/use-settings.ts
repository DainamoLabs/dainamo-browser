import { useCallback, useEffect, useRef, useState } from 'react'
import type { PageSettableSettingKey } from '@shared/ipc/contract'
import type { SettingKey, Settings } from '@shared/settings/schema'
import { bridge } from '../bridge'
import { useVisibilityRefresh } from '../use-visibility-refresh'
import { createPendingWrites } from './pending-writes'

export interface SettingsState {
  /** Null until loaded. */
  readonly settings: Settings | null
  readonly failed: boolean
  /** Saves a setting, shown at once; rejects (with main's message) if main refuses it. */
  readonly set: <K extends PageSettableSettingKey>(key: K, value: Settings[K]) => Promise<void>
  readonly reset: (key: SettingKey) => Promise<void>
  /** Takes a snapshot main returned for another call (e.g. the folder dialog). */
  readonly replace: (settings: Settings) => void
}

/**
 * The settings, owned by main: loaded on mount, replaced by main's answer to every change,
 * and by the `settings:changed` event when they change elsewhere (another settings page or
 * window, the new-tab page's customize panel).
 *
 * Writes are shown at once and sent in order per key. Until the newest write of a key is
 * answered, every snapshot (an older write's answer, an event, a reload) shows that write's
 * value, so quick changes never flick back to an older one.
 */
export function useSettings(): SettingsState {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [failed, setFailed] = useState(false)
  const pending = useRef(createPendingWrites<Settings>()).current

  /** Shows a snapshot from main, with writes still in flight on top. */
  const show = useCallback(
    (snapshot: Settings) => {
      setSettings(pending.apply(snapshot))
    },
    [pending],
  )

  const reload = useCallback(() => {
    if (bridge === undefined) return
    bridge.settings
      .getAll()
      .then((all) => {
        show(all)
        setFailed(false)
      })
      .catch((error: unknown) => {
        console.error('[settings] could not load settings', error)
        setFailed(true)
      })
  }, [show])

  useEffect(() => {
    if (bridge === undefined) return undefined
    const unsubscribe = bridge.settings.onChanged(show)
    reload()
    return unsubscribe
  }, [reload, show])
  useVisibilityRefresh(reload)

  const set = useCallback(
    async <K extends PageSettableSettingKey>(key: K, value: Settings[K]): Promise<void> => {
      const api = bridge
      if (api === undefined) throw new Error('settings are unavailable')
      const write = pending.start(key, value)
      setSettings((previous) => (previous === null ? previous : pending.apply(previous)))
      try {
        const answer = await write.send(() => api.settings.set(key, value))
        write.finish()
        show(answer)
      } catch (error) {
        // A refused value disappears; what main has is shown again (unless a newer write of
        // the key is still pending, which then stays on top).
        write.finish()
        reload()
        throw error
      }
    },
    [pending, reload, show],
  )

  const reset = useCallback(
    async (key: SettingKey): Promise<void> => {
      if (bridge === undefined) throw new Error('settings are unavailable')
      show(await bridge.settings.reset(key))
    },
    [show],
  )

  return { settings, failed, set, reset, replace: show }
}
