import type { ContentInsets } from '@shared/ipc/contract'

export interface Size {
  readonly width: number
  readonly height: number
}

export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * Bounds of the active tab's view inside the window's content area. Computed in the main
 * process from the window size, so the view follows window resizes without waiting for the
 * renderer (docs/architecture.md, "Layout").
 */
export function computeViewBounds(content: Size, insets: ContentInsets): Rect {
  const x = Math.min(insets.left, content.width)
  const y = Math.min(insets.top, content.height)
  return {
    x,
    y,
    width: Math.max(0, content.width - x - insets.right),
    height: Math.max(0, content.height - y - insets.bottom),
  }
}
