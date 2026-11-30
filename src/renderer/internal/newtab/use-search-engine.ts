import { useEffect, useState } from 'react'
import type { SearchEngineInfo } from '@shared/ipc/contract'
import { isValidSearchTemplate } from '@shared/search-engines'
import { bridge } from '../bridge'

/**
 * The configured search engine, fetched on mount and when the page becomes visible again (it
 * may have changed in settings); null until it arrives or if it is unavailable.
 */
export function useSearchEngine(): SearchEngineInfo | null {
  const [engine, setEngine] = useState<SearchEngineInfo | null>(null)

  useEffect(() => {
    let active = true
    const load = () => {
      if (bridge === undefined) return
      bridge.search
        .getEngine()
        .then((info) => {
          if (!active) return
          if (!isValidSearchTemplate(info.template)) {
            console.error('[newtab] search engine has an invalid template', { id: info.id })
            return
          }
          setEngine(info)
        })
        .catch((error: unknown) => {
          console.error('[newtab] search engine unavailable', error)
        })
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') load()
    }
    load()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  return engine
}
