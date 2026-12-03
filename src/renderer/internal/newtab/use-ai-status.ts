import { useCallback, useEffect, useRef, useState } from 'react'
import type { NewTabAiStatus } from '@shared/ipc/contract'
import { bridge } from '../bridge'
import { useVisibilityRefresh } from '../use-visibility-refresh'

/** Where Ask AI would send a question: unknown until main answers, or failed to read. */
export type AiStatusView =
  | { readonly kind: 'checking' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'known'; readonly status: NewTabAiStatus }

export interface AiStatusState {
  /** Null while Ask AI is off. */
  readonly view: AiStatusView | null
  /** Reads it again (the user may have changed the model in the sidebar or in Settings). */
  readonly refresh: () => void
  /** Takes a status main sent with another answer (Ask AI's). */
  readonly replace: (status: NewTabAiStatus) => void
}

/**
 * The model Ask AI would use in this window (D-126), read from main's state: no provider is
 * contacted. Read while `enabled`, on mount, when the page becomes visible again and on
 * `refresh`; answers that arrive out of order are dropped. A failed read is shown as such
 * (the page then sends nothing, D-129) until a later read succeeds.
 */
export function useAiStatus(enabled: boolean): AiStatusState {
  const [view, setView] = useState<AiStatusView>({ kind: 'checking' })
  const latest = useRef(0)

  const refresh = useCallback(() => {
    if (!enabled) return
    latest.current += 1
    const request = latest.current
    const read =
      bridge === undefined
        ? Promise.reject(new Error('no internal-page bridge'))
        : bridge.newTab.getAiStatus()
    read.then(
      (status) => {
        if (request === latest.current) setView({ kind: 'known', status })
      },
      (error: unknown) => {
        console.error('[newtab] AI status unavailable', error)
        if (request === latest.current) setView({ kind: 'failed' })
      },
    )
  }, [enabled])

  const replace = useCallback((status: NewTabAiStatus) => {
    // Newer than any read in flight.
    latest.current += 1
    setView({ kind: 'known', status })
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])
  useVisibilityRefresh(refresh)

  return { view: enabled ? view : null, refresh, replace }
}
