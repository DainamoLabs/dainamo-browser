/**
 * Geometry of the address-bar dropdown, shared by main (which sizes the overlay view) and
 * the overlay page (which draws rows at exactly these heights).
 */

/** Height of one row, in CSS px. */
export const SUGGESTION_ROW_HEIGHT = 34
/** Space above the first and below the last row. */
export const SUGGESTION_LIST_PADDING = 4
/** Gap between the address bar and the dropdown. */
export const SUGGESTION_ANCHOR_GAP = 4
/** Rounded corners of the dropdown (the view is clipped to them). */
export const SUGGESTION_RADIUS = 10
/** The dropdown is at least this wide (when the window allows). */
export const SUGGESTION_MIN_WIDTH = 360

export interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * Where the overlay goes for `rows` rows under the address bar `anchor`, inside a window
 * content area of `content`: as wide as the address bar (at least the minimum width), never
 * past the window's edges.
 */
export function overlayBounds(
  anchor: Box,
  rows: number,
  content: { readonly width: number; readonly height: number },
): Box {
  const height = Math.max(0, rows) * SUGGESTION_ROW_HEIGHT + 2 * SUGGESTION_LIST_PADDING + 2
  const width = Math.min(Math.max(anchor.width, SUGGESTION_MIN_WIDTH), content.width)
  const x = Math.max(0, Math.min(anchor.x, content.width - width))
  const y = Math.min(anchor.y + anchor.height + SUGGESTION_ANCHOR_GAP, content.height)
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(Math.max(0, Math.min(height, content.height - y))),
  }
}
