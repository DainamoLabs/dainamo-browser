import { useCallback, useEffect, useState } from 'react'
import type { NewTabPreferenceKey, NewTabPreferences, WallpaperOutcome } from '@shared/ipc/contract'
import { bridge } from '../bridge'
import { useVisibilityRefresh } from '../use-visibility-refresh'

const FIELDS: Readonly<
  Record<NewTabPreferenceKey, 'showShortcuts' | 'showAiElements' | 'showWallpaper'>
> = {
  'newTab.showShortcuts': 'showShortcuts',
  'newTab.showAiElements': 'showAiElements',
  'newTab.showWallpaper': 'showWallpaper',
}

export interface NewTabPreferencesState {
  /** Null until loaded (sections stay hidden rather than flashing in and out). */
  readonly preferences: NewTabPreferences | null
  readonly setPreference: (key: NewTabPreferenceKey, value: boolean) => void
  readonly chooseWallpaper: () => Promise<WallpaperOutcome | 'failed'>
  readonly removeWallpaper: () => Promise<boolean>
  /** Fetches the preferences again. */
  readonly reload: () => void
}

/**
 * The page's settings, owned by main: loaded on mount and whenever the page becomes visible
 * again (another new-tab page may have changed them), and replaced by main's answer to every
 * change.
 */
export function useNewTabPreferences(): NewTabPreferencesState {
  const [preferences, setPreferences] = useState<NewTabPreferences | null>(null)

  const reload = useCallback(() => {
    if (bridge === undefined) return
    bridge.newTab
      .getPreferences()
      .then(setPreferences)
      .catch((error: unknown) => {
        console.error('[newtab] preferences unavailable', error)
      })
  }, [])

  useEffect(() => {
    reload()
  }, [reload])
  useVisibilityRefresh(reload)

  const setPreference = useCallback(
    (key: NewTabPreferenceKey, value: boolean) => {
      if (bridge === undefined) return
      setPreferences((previous) =>
        previous === null ? previous : { ...previous, [FIELDS[key]]: value },
      )
      bridge.newTab
        .setPreference(key, value)
        .then(setPreferences)
        .catch((error: unknown) => {
          console.error('[newtab] saving a preference failed', { key }, error)
          reload()
        })
    },
    [reload],
  )

  const chooseWallpaper = useCallback(async (): Promise<WallpaperOutcome | 'failed'> => {
    if (bridge === undefined) return 'failed'
    try {
      const result = await bridge.newTab.chooseWallpaper()
      setPreferences(result.preferences)
      return result.outcome
    } catch (error) {
      console.error('[newtab] choosing a wallpaper failed', error)
      return 'failed'
    }
  }, [])

  const removeWallpaper = useCallback(async (): Promise<boolean> => {
    if (bridge === undefined) return false
    try {
      setPreferences(await bridge.newTab.removeWallpaper())
      return true
    } catch (error) {
      console.error('[newtab] removing the wallpaper failed', error)
      return false
    }
  }, [])

  return { preferences, setPreference, chooseWallpaper, removeWallpaper, reload }
}
