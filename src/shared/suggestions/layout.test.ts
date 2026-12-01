import { describe, expect, it } from 'vitest'
import {
  overlayBounds,
  SUGGESTION_ANCHOR_GAP,
  SUGGESTION_LIST_PADDING,
  SUGGESTION_MIN_WIDTH,
  SUGGESTION_ROW_HEIGHT,
} from './layout'

const content = { width: 1280, height: 800 }

describe('overlayBounds', () => {
  it('sits under the address bar, as wide as it, as tall as its rows', () => {
    expect(overlayBounds({ x: 200, y: 44, width: 700, height: 30 }, 3, content)).toEqual({
      x: 200,
      y: 44 + 30 + SUGGESTION_ANCHOR_GAP,
      width: 700,
      height: 3 * SUGGESTION_ROW_HEIGHT + 2 * SUGGESTION_LIST_PADDING + 2,
    })
  })

  it('keeps a minimum width and stays inside the window', () => {
    const narrow = overlayBounds({ x: 900, y: 44, width: 200, height: 30 }, 2, {
      width: 1000,
      height: 800,
    })
    expect(narrow.width).toBe(SUGGESTION_MIN_WIDTH)
    expect(narrow.x + narrow.width).toBeLessThanOrEqual(1000)
    const tiny = overlayBounds({ x: 10, y: 44, width: 600, height: 30 }, 8, {
      width: 300,
      height: 120,
    })
    expect(tiny).toEqual({ x: 0, y: 78, width: 300, height: 42 })
  })
})
