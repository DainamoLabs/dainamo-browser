import { describe, expect, it } from 'vitest'
import { nextZoomFactor, zoomPercentOf } from './zoom'

describe('nextZoomFactor', () => {
  it('steps through Chrome zoom levels', () => {
    expect(nextZoomFactor(1, 'in')).toBe(1.1)
    expect(nextZoomFactor(1.1, 'in')).toBe(1.25)
    expect(nextZoomFactor(1, 'out')).toBe(0.9)
    expect(nextZoomFactor(0.9, 'out')).toBe(0.8)
    expect(nextZoomFactor(1.75, 'reset')).toBe(1)
  })

  it('stops at the ends and snaps factors between steps', () => {
    expect(nextZoomFactor(5, 'in')).toBe(5)
    expect(nextZoomFactor(0.25, 'out')).toBe(0.25)
    expect(nextZoomFactor(1.05, 'in')).toBe(1.1)
    expect(nextZoomFactor(1.05, 'out')).toBe(1)
    // Factors come back from Chromium slightly off.
    expect(nextZoomFactor(1.0999999, 'in')).toBe(1.25)
    expect(nextZoomFactor(Number.NaN, 'in')).toBe(1)
  })
})

describe('zoomPercentOf', () => {
  it('rounds to whole percent', () => {
    expect(zoomPercentOf(1)).toBe(100)
    expect(zoomPercentOf(1.0999999)).toBe(110)
    expect(zoomPercentOf(0.333)).toBe(33)
    expect(zoomPercentOf(0)).toBe(100)
  })
})
