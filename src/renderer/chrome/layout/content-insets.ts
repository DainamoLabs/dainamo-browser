import type { ContentInsets } from '@shared/ipc/contract'

/** Must match the upper bound of `contentInsetsSchema` in the IPC contract. */
const MAX_INSET = 10_000

export interface ContentRect {
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly left: number
}

export interface ViewportSize {
  readonly width: number
  readonly height: number
}

function toInset(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(MAX_INSET, Math.max(0, Math.round(value)))
}

/**
 * Converts the content area's client rect into insets from the window's inner edges:
 * whole, non-negative CSS px, as the IPC contract requires.
 */
export function insetsFromRect(rect: ContentRect, viewport: ViewportSize): ContentInsets {
  return {
    top: toInset(rect.top),
    right: toInset(viewport.width - rect.right),
    bottom: toInset(viewport.height - rect.bottom),
    left: toInset(rect.left),
  }
}

export function sameInsets(a: ContentInsets | null, b: ContentInsets): boolean {
  return (
    a !== null &&
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom &&
    a.left === b.left
  )
}
