import { useEffect, useState } from 'react'
import type { SearchEngineInfo } from '@shared/ipc/contract'
import { isValidSearchTemplate } from '@shared/search-engines'
import { bridge } from '../bridge'

/**
 * The configured search engine, fetched once on mount; null until it arrives or if it is
 * unavailable (failures are logged, and the address bar then shows no hint).
 */
export function useSearchEngine(): SearchEngineInfo | null {
  const [engine, setEngine] = useState<SearchEngineInfo | null>(null)

  useEffect(() => {
    let active = true
    bridge.search
      .getEngine()
      .then((info) => {
        if (!active) return
        if (!isValidSearchTemplate(info.template)) {
          console.error('[search] engine has an invalid template', { id: info.id })
          return
        }
        setEngine(info)
      })
      .catch((error: unknown) => {
        console.error('[search] engine unavailable', error)
      })
    return () => {
      active = false
    }
  }, [])

  return engine
}
