import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * A flag that turns on for `durationMs` (a "Copied" tick), restarting on each `flash()`. Its
 * timer is cleared when the component unmounts.
 */
export function useFlash(durationMs: number): readonly [boolean, () => void] {
  const [on, setOn] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current)
    },
    [],
  )
  const flash = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current)
    setOn(true)
    timer.current = setTimeout(() => {
      timer.current = null
      setOn(false)
    }, durationMs)
  }, [durationMs])
  return [on, flash] as const
}
