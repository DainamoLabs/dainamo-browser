import { describe, expect, it } from 'vitest'
import { computeViewBounds } from './layout'

describe('computeViewBounds', () => {
  it('places the view inside the insets', () => {
    expect(
      computeViewBounds({ width: 1280, height: 800 }, { top: 80, right: 320, bottom: 0, left: 0 }),
    ).toEqual({ x: 0, y: 80, width: 960, height: 720 })
  })

  it('never produces negative sizes or positions outside the window', () => {
    expect(
      computeViewBounds({ width: 300, height: 200 }, { top: 500, right: 400, bottom: 0, left: 0 }),
    ).toEqual({ x: 0, y: 200, width: 0, height: 0 })
  })
})
