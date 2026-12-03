import { useCallback, useEffect, useRef, useState } from 'react'
import { HUB_REFRESH_MS, hubRefreshStep } from '@shared/llm-hub'

/**
 * Re-reads LLM Hub's states while a status UI is open (`active`: the picker, a hub's card in
 * Settings; D-131): every `HUB_REFRESH_MS` while its window has the focus and the page is
 * visible (a blur pauses it, the focus resumes it with a read), at most
 * `HUB_REFRESH_MAX_READS` times. Then `expired` is true and nothing is read until `restart`
 * (the UI is opened again, or Refresh is clicked). The first read, when the UI opens, is the
 * caller's.
 */
export function useHubRefresh(
  active: boolean,
  read: () => void,
): { readonly expired: boolean; readonly restart: () => void } {
  const [run, setRun] = useState(0)
  const [expired, setExpired] = useState(false)
  const reader = useRef(read)

  useEffect(() => {
    reader.current = read
  }, [read])

  useEffect(() => {
    if (!active) return
    let reads = 0
    // Opened by the user just now: the window has the focus until it says otherwise.
    let focused = true
    let paused = false
    const tick = () => {
      const step = hubRefreshStep({
        reads,
        focused,
        visible: document.visibilityState === 'visible',
      })
      if (step === 'expire') {
        clearInterval(timer)
        setExpired(true)
        return
      }
      paused = step === 'pause'
      if (paused) return
      reads += 1
      reader.current()
    }
    const timer = setInterval(tick, HUB_REFRESH_MS)
    const onBlur = () => {
      focused = false
    }
    const onFocus = () => {
      focused = true
      if (paused) tick()
    }
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(timer)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
    }
  }, [active, run])

  const restart = useCallback(() => {
    setExpired(false)
    setRun((count) => count + 1)
  }, [])

  return { expired, restart }
}
