import { useEffect, useRef, useState } from 'react'

/** How often a streaming answer is re-parsed and re-rendered, at most. */
export const STREAM_RENDER_INTERVAL_MS = 150

/**
 * The text to render for a source that may still be streaming. While it streams, the
 * rendered text follows at most every {@link STREAM_RENDER_INTERVAL_MS} (each render
 * re-parses the whole answer); once it stops, the source is rendered as it is, at once. A
 * source that no longer continues the rendered text (an answer regenerated in place) is
 * rendered at once too.
 */
export function useStreamingSource(source: string, streaming: boolean): string {
  const [shown, setShown] = useState(source)
  const latest = useRef(source)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    latest.current = source
    if (!streaming || timer.current !== null) return
    timer.current = setTimeout(() => {
      timer.current = null
      setShown(latest.current)
    }, STREAM_RENDER_INTERVAL_MS)
  }, [source, streaming])

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current)
    },
    [],
  )

  return streaming && source.startsWith(shown) ? shown : source
}
