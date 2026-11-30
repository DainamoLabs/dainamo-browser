import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'

/** How long a security-sensitive button ignores input after it appears (Chrome uses ~500ms). */
export const ACTIVATION_DELAY_MS = 750

export interface ActivationGuard {
  /** False while the button must ignore activation. */
  readonly armed: boolean
  /** Spread onto the button: records whether the press started while armed. */
  readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void
  /**
   * Whether a click should count: armed, and either a keyboard activation or a pointer press
   * that began after arming (a press started earlier, on the page underneath, does not).
   */
  readonly accepts: (event: { readonly detail: number }) => boolean
}

/**
 * Protects buttons that appear under the cursor because a page asked for them (prompt bars)
 * from clickjacking: a page can raise the prompt right before a click it solicited. The
 * guard restarts whenever `resetKey` changes (a new request) or the window's focus changes,
 * so the button is also inactive for a moment after the window comes back to the front.
 */
export function useActivationDelay(resetKey: unknown, windowFocused: boolean): ActivationGuard {
  // A fresh token for every request and every focus change; the button is armed only once
  // the delay has elapsed for the current token.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the deps are the reset triggers
  const token = useMemo(() => ({}), [resetKey, windowFocused])
  const [armedToken, setArmedToken] = useState<object | null>(null)
  const pressStartedArmed = useRef(false)
  const armed = armedToken === token

  useEffect(() => {
    const timer = setTimeout(() => {
      setArmedToken(token)
    }, ACTIVATION_DELAY_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [token])

  return {
    armed,
    onPointerDown: () => {
      pressStartedArmed.current = armed
    },
    accepts: (event) => {
      if (!armed) return false
      // detail is 0 for keyboard-generated clicks.
      if (event.detail === 0) return true
      const ok = pressStartedArmed.current
      pressStartedArmed.current = false
      return ok
    },
  }
}
