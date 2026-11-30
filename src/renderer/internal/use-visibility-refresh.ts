import { useEffect, useRef } from 'react'

/**
 * Calls `refresh` when the page becomes visible again (its tab was switched back to), so a
 * list edited elsewhere (another tab, the address bar's star) is current.
 */
export function useVisibilityRefresh(refresh: () => void): void {
  const latest = useRef(refresh)
  useEffect(() => {
    latest.current = refresh
  })
  useEffect(() => {
    const onChange = () => {
      if (document.visibilityState === 'visible') latest.current()
    }
    document.addEventListener('visibilitychange', onChange)
    return () => {
      document.removeEventListener('visibilitychange', onChange)
    }
  }, [])
}
