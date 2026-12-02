import { useCallback, useEffect, useState } from 'react'
import type { ProvidersState } from '@shared/ipc/contract'
import { bridge } from '../../bridge'
import { useVisibilityRefresh } from '../../use-visibility-refresh'

export interface AiProvidersHook {
  readonly state: ProvidersState | null
  readonly failed: boolean
  readonly refresh: () => void
}

/** Settings → AI's snapshot: loaded once, then kept current by main's change events. */
export function useAiProviders(): AiProvidersHook {
  const [state, setState] = useState<ProvidersState | null>(null)
  const [failed, setFailed] = useState(false)

  const refresh = useCallback(() => {
    if (bridge === undefined) return
    bridge.ai.getProviders().then(
      (next) => {
        setState(next)
        setFailed(false)
      },
      (reason: unknown) => {
        console.error('[settings] could not load the model providers', reason)
        setFailed(true)
      },
    )
  }, [])

  useEffect(() => {
    refresh()
    if (bridge === undefined) return undefined
    return bridge.ai.onChanged((next) => {
      setState(next)
      setFailed(false)
    })
  }, [refresh])
  useVisibilityRefresh(refresh)

  return { state, failed, refresh }
}
