import { AI_SIDEBAR_WIDTH } from '@shared/settings/schema'

/** Keyboard resizing step of the sidebar's handle, in CSS px. */
export const SIDEBAR_KEY_STEP = 16

/**
 * The widest the sidebar may be in a window `viewportWidth` CSS px wide: the schema's
 * maximum, but at most half the window (never below the schema's minimum).
 */
export function maxSidebarWidth(viewportWidth: number): number {
  const half = Number.isFinite(viewportWidth) ? Math.floor(viewportWidth / 2) : Infinity
  return Math.max(AI_SIDEBAR_WIDTH.min, Math.min(AI_SIDEBAR_WIDTH.max, half))
}

/**
 * Keeps a width within the settings schema's bounds and half the window, in whole CSS px.
 */
export function clampSidebarWidth(width: number, viewportWidth = Infinity): number {
  if (!Number.isFinite(width))
    return Math.min(AI_SIDEBAR_WIDTH.default, maxSidebarWidth(viewportWidth))
  return Math.min(maxSidebarWidth(viewportWidth), Math.max(AI_SIDEBAR_WIDTH.min, Math.round(width)))
}

/**
 * The width while dragging the handle on the sidebar's left edge: moving left widens it.
 * `startX` and `x` are pointer positions, `startWidth` the width when the drag began.
 */
export function draggedSidebarWidth(
  startWidth: number,
  startX: number,
  x: number,
  viewportWidth = Infinity,
): number {
  return clampSidebarWidth(startWidth + (startX - x), viewportWidth)
}
