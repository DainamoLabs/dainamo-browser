import { describe, expect, it } from 'vitest'
import { clampSidebarWidth, draggedSidebarWidth, maxSidebarWidth } from './sidebar-width'

describe('clampSidebarWidth', () => {
  it('keeps widths within the schema bounds, in whole pixels', () => {
    expect(clampSidebarWidth(100)).toBe(280)
    expect(clampSidebarWidth(9_999)).toBe(560)
    expect(clampSidebarWidth(400.6)).toBe(401)
    expect(clampSidebarWidth(Number.NaN)).toBe(360)
  })
})

describe('draggedSidebarWidth', () => {
  it('widens when the handle moves left and narrows when it moves right', () => {
    expect(draggedSidebarWidth(360, 900, 860)).toBe(400)
    expect(draggedSidebarWidth(360, 900, 950)).toBe(310)
  })

  it('stops at the bounds', () => {
    expect(draggedSidebarWidth(360, 900, 0)).toBe(560)
    expect(draggedSidebarWidth(360, 900, 2000)).toBe(280)
  })
})

describe('half-window cap', () => {
  it('never lets the sidebar take more than half the window, nor less than the minimum', () => {
    expect(maxSidebarWidth(1440)).toBe(560)
    expect(maxSidebarWidth(900)).toBe(450)
    expect(maxSidebarWidth(401)).toBe(280)
    expect(clampSidebarWidth(560, 900)).toBe(450)
    expect(clampSidebarWidth(Number.NaN, 600)).toBe(300)
    expect(draggedSidebarWidth(360, 900, 0, 900)).toBe(450)
  })
})
