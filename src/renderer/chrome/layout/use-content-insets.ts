import { useLayoutEffect } from 'react'
import type { RefObject } from 'react'
import type { ContentInsets } from '@shared/ipc/contract'
import { bridge } from '../bridge'
import { insetsFromRect, sameInsets } from './content-insets'

/**
 * Reports where `ref`'s element sits in the window, so the main process can place the
 * active tab's web view over it. Sends once on mount, then whenever the element's box or the
 * window size changes, skipping values identical to the last successful report.
 */
export function useContentInsets(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = ref.current
    if (element === null) return
    let lastSent: ContentInsets | null = null
    let disposed = false

    const report = () => {
      const insets = insetsFromRect(element.getBoundingClientRect(), {
        width: window.innerWidth,
        height: window.innerHeight,
      })
      if (sameInsets(lastSent, insets)) return
      lastSent = insets
      bridge.layout.setContentInsets(insets).catch((error: unknown) => {
        console.error('[layout] setContentInsets failed', insets, error)
        // Allow the next change (or an identical retry) to be sent again.
        if (!disposed && sameInsets(lastSent, insets)) lastSent = null
      })
    }

    report()
    // The content area's size changes whenever chrome above or beside it changes height or
    // width; the root catches window-level layout changes.
    const observer = new ResizeObserver(report)
    observer.observe(element)
    observer.observe(document.documentElement)
    window.addEventListener('resize', report)
    return () => {
      disposed = true
      observer.disconnect()
      window.removeEventListener('resize', report)
    }
  }, [ref])
}
