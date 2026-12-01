import { useEffect, useState } from 'react'
import { bridge } from './bridge'

/**
 * Whether this page's tab is in a private window (the new-tab and downloads pages, D-050):
 * null until the main process answers. A failed answer counts as private, so a page never
 * shows the regular profile's shortcuts in a window it could not identify. Without a bridge
 * (not in a tab) the page can read no profile data anyway, so it renders as regular.
 */
export function useIsPrivateWindow(): boolean | null {
  const [isPrivate, setPrivate] = useState<boolean | null>(bridge === undefined ? false : null)
  useEffect(() => {
    if (bridge === undefined) return undefined
    let current = true
    bridge.pages
      .getWindowKind()
      .then(({ isPrivate: answer }) => {
        if (current) setPrivate(answer)
      })
      .catch((error: unknown) => {
        console.error('[pages] window kind unavailable', error)
        if (current) setPrivate(true)
      })
    return () => {
      current = false
    }
  }, [])
  return isPrivate
}
