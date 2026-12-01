import { describe, expect, it, vi } from 'vitest'
import {
  cascadeBounds,
  clampToDisplays,
  displayFor,
  isPlausibleRect,
  MIN_WINDOW_SIZE,
  placementOf,
  watchPlacement,
  type DisplayArea,
} from './window-placement'

/** A 1440×900 laptop with a 25px menu bar at the origin. */
const LAPTOP: DisplayArea = { workArea: { x: 0, y: 25, width: 1440, height: 875 } }
/** A 2560×1440 monitor to the left of it (negative coordinates), taskbar at the bottom. */
const LEFT_MONITOR: DisplayArea = { workArea: { x: -2560, y: -300, width: 2560, height: 1400 } }
/** A monitor above the laptop. */
const ABOVE: DisplayArea = { workArea: { x: 0, y: -1080, width: 1920, height: 1080 } }

describe('clampToDisplays', () => {
  it('keeps a window that fits where it was', () => {
    const bounds = { x: 100, y: 60, width: 1200, height: 780 }
    expect(clampToDisplays(bounds, [LAPTOP])).toEqual(bounds)
  })

  it('keeps a window whose title is on one display and most of it on another', () => {
    const upper: DisplayArea = {
      workArea: { x: 0, y: 25, width: 1920, height: 1055 },
    }
    const lower: DisplayArea = {
      workArea: { x: 0, y: 1080, width: 1920, height: 1080 },
    }
    const hanging = { x: 100, y: 700, width: 1200, height: 900 }
    expect(clampToDisplays(hanging, [upper, lower])).toEqual(hanging)
    expect(clampToDisplays(hanging, [lower, upper])).toEqual(hanging)
    // With the upper display gone, its title strip is nowhere: moved onto the lower one.
    expect(clampToDisplays(hanging, [lower])).toEqual({ x: 100, y: 1080, width: 1200, height: 900 })
  })

  it('keeps windows on displays at negative coordinates', () => {
    const left = { x: -2400, y: -200, width: 1600, height: 1000 }
    expect(clampToDisplays(left, [LAPTOP, LEFT_MONITOR])).toEqual(left)
    const above = { x: 200, y: -1000, width: 1000, height: 700 }
    expect(clampToDisplays(above, [LAPTOP, ABOVE])).toEqual(above)
  })

  it('keeps a window spanning two displays while its title strip is reachable', () => {
    const spanning = { x: -600, y: 100, width: 1200, height: 700 }
    expect(clampToDisplays(spanning, [LAPTOP, LEFT_MONITOR])).toEqual(spanning)
  })

  it('moves a window from a display that is gone onto the nearest one', () => {
    // Saved on the left monitor, which is now unplugged.
    const left = { x: -2400, y: -200, width: 1200, height: 800 }
    expect(clampToDisplays(left, [LAPTOP])).toEqual({ x: 0, y: 25, width: 1200, height: 800 })
    // Far away on the other side.
    expect(clampToDisplays({ x: 9000, y: 9000, width: 800, height: 600 }, [LAPTOP])).toEqual({
      x: 640,
      y: 300,
      width: 800,
      height: 600,
    })
  })

  it('brings back a window whose title strip is above or below the work area', () => {
    expect(clampToDisplays({ x: 100, y: 0, width: 800, height: 600 }, [LAPTOP])).toEqual({
      x: 100,
      y: 25,
      width: 800,
      height: 600,
    })
    expect(clampToDisplays({ x: 100, y: 880, width: 800, height: 600 }, [LAPTOP])).toEqual({
      x: 100,
      y: 300,
      width: 800,
      height: 600,
    })
  })

  it('brings back a window with almost nothing left on screen horizontally', () => {
    expect(clampToDisplays({ x: 1400, y: 100, width: 800, height: 600 }, [LAPTOP])).toEqual({
      x: 640,
      y: 100,
      width: 800,
      height: 600,
    })
  })

  it('enforces the minimum size and shrinks windows larger than the display', () => {
    expect(clampToDisplays({ x: 10, y: 40, width: 20, height: 10 }, [LAPTOP])).toEqual({
      x: 10,
      y: 40,
      ...MIN_WINDOW_SIZE,
    })
    expect(clampToDisplays({ x: -50, y: 0, width: 5000, height: 3000 }, [LAPTOP])).toEqual({
      x: 0,
      y: 25,
      width: 1440,
      height: 875,
    })
  })

  it('rounds fractional coordinates and leaves bounds alone without displays', () => {
    expect(clampToDisplays({ x: 10.4, y: 40.6, width: 800.5, height: 600.2 }, [LAPTOP])).toEqual({
      x: 10,
      y: 41,
      width: 801,
      height: 600,
    })
    expect(clampToDisplays({ x: 5, y: 5, width: 10, height: 10 }, [])).toEqual({
      x: 5,
      y: 5,
      ...MIN_WINDOW_SIZE,
    })
  })
})

describe('displayFor', () => {
  it('picks the display a window is mostly on, else the nearest', () => {
    expect(displayFor({ x: -300, y: 100, width: 1000, height: 600 }, [LAPTOP, LEFT_MONITOR])).toBe(
      LAPTOP,
    )
    expect(displayFor({ x: -900, y: 100, width: 1000, height: 600 }, [LAPTOP, LEFT_MONITOR])).toBe(
      LEFT_MONITOR,
    )
    expect(displayFor({ x: -9000, y: 0, width: 100, height: 100 }, [LAPTOP, LEFT_MONITOR])).toBe(
      LEFT_MONITOR,
    )
    expect(displayFor({ x: 0, y: 0, width: 1, height: 1 }, [])).toBeNull()
  })
})

describe('cascadeBounds', () => {
  it('offsets a new window from the one it opens over', () => {
    expect(cascadeBounds({ x: 100, y: 60, width: 1000, height: 700 }, [LAPTOP])).toEqual({
      x: 124,
      y: 84,
      width: 1000,
      height: 700,
    })
  })

  it('starts again at the top-left corner when the offset window would leave the display', () => {
    expect(cascadeBounds({ x: 430, y: 180, width: 1000, height: 700 }, [LAPTOP])).toEqual({
      x: 0,
      y: 25,
      width: 1000,
      height: 700,
    })
    expect(
      cascadeBounds({ x: -2000, y: -200, width: 1000, height: 700 }, [LAPTOP, LEFT_MONITOR]),
    ).toEqual({ x: -1976, y: -176, width: 1000, height: 700 })
  })

  it('has no answer without displays', () => {
    expect(cascadeBounds({ x: 0, y: 0, width: 800, height: 600 }, [])).toBeUndefined()
  })
})

describe('placementOf and isPlausibleRect', () => {
  it('saves the normal bounds and the state', () => {
    const win = (maximized: boolean, fullScreen: boolean) => ({
      getNormalBounds: () => ({ x: 1, y: 2, width: 800, height: 600 }),
      isMaximized: () => maximized,
      isFullScreen: () => fullScreen,
    })
    expect(placementOf(win(false, false))).toEqual({
      bounds: { x: 1, y: 2, width: 800, height: 600 },
      state: 'normal',
    })
    expect(placementOf(win(true, false)).state).toBe('maximized')
    expect(placementOf(win(true, true)).state).toBe('fullscreen')
  })

  it('accepts only finite integer rectangles of a positive size', () => {
    expect(isPlausibleRect({ x: -2560, y: -300, width: 800, height: 600 })).toBe(true)
    expect(isPlausibleRect({ x: 0, y: 0, width: 0, height: 600 })).toBe(false)
    expect(isPlausibleRect({ x: 0.5, y: 0, width: 800, height: 600 })).toBe(false)
    expect(isPlausibleRect({ x: Number.NaN, y: 0, width: 800, height: 600 })).toBe(false)
    expect(isPlausibleRect({ x: 0, y: 0, width: 1e9, height: 600 })).toBe(false)
  })
})

describe('watchPlacement', () => {
  it('reports moves, resizes and state changes until stopped', () => {
    const listeners = new Map<string, () => void>()
    const win = {
      on: (event: string, listener: () => void) => listeners.set(event, listener),
      off: (event: string) => listeners.delete(event),
    }
    const onChange = vi.fn()
    const stop = watchPlacement(win as unknown as Parameters<typeof watchPlacement>[0], onChange)
    expect([...listeners.keys()].sort()).toEqual([
      'enter-full-screen',
      'leave-full-screen',
      'maximize',
      'move',
      'resize',
      'unmaximize',
    ])
    listeners.get('move')?.()
    expect(onChange).toHaveBeenCalledTimes(1)
    stop()
    expect(listeners.size).toBe(0)
  })
})
