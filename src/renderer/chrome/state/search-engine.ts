import { useEffect, useState } from 'react'
import type { SearchEngineInfo } from '@shared/ipc/contract'
import { isValidSearchTemplate } from '@shared/search-engines'
import { bridge } from '../bridge'

/**
 * The configured search engine: fetched on mount and replaced whenever it changes in
 * settings, so the address bar's hint follows at once. Null until it arrives or if it is
 * unavailable (failures are logged, and the address bar then shows no hint).
 */
export function useSearchEngine(): SearchEngineInfo | null {
  const [engine, setEngine] = useState<SearchEngineInfo | null>(null)

  useEffect(() => {
    let active = true
    /** A change event may overtake the initial fetch; the fetch must not undo it. */
    let changed = false
    const accept = (info: SearchEngineInfo) => {
      if (!isValidSearchTemplate(info.template)) {
        console.error('[search] engine has an invalid template', { id: info.id })
        return
      }
      setEngine(info)
    }
    const unsubscribe = bridge.search.onEngineChanged((info) => {
      changed = true
      accept(info)
    })
    bridge.search
      .getEngine()
      .then((info) => {
        if (active && !changed) accept(info)
      })
      .catch((error: unknown) => {
        console.error('[search] engine unavailable', error)
      })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  return engine
}
