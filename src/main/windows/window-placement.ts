import type { BrowserWindow } from 'electron'

/**
 * Where browser windows go (docs/architecture.md, "Window placement"; D-063). Pure, so the
 * clamping can be unit-tested without displays; `index.ts` reads Electron's `screen`.
 */

export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** A connected display as far as placement goes (structurally Electron's `Display`). */
export interface DisplayArea {
  /** The display minus the menu bar, dock or taskbar. */
  readonly workArea: Rect
}

/** How a window was shown when saved: restored maximized or full screen, or at its bounds. */
export const WINDOW_STATES = ['normal', 'maximized', 'fullscreen'] as const

export type WindowState = (typeof WINDOW_STATES)[number]

/** A regular window's saved size and position (its normal bounds) and state. */
export interface WindowPlacement {
  /** The window's bounds when neither maximized nor full screen (`getNormalBounds()`). */
  readonly bounds: Rect
  readonly state: WindowState
}

/** Electron's `minWidth`/`minHeight` for browser windows. */
export const MIN_WINDOW_SIZE = { width: 480, height: 360 } as const

/** A new window's size when there is nothing to go by. */
export const DEFAULT_WINDOW_SIZE = { width: 1280, height: 820 } as const

/** How far a new window is offset from the window it opens over. */
export const CASCADE_OFFSET = 24

/**
 * How much of a restored window must stay on a display to be left where it was: its title
 * strip (where it is dragged from) fully inside the work area vertically, and this much of
 * it horizontally.
 */
const MIN_VISIBLE_WIDTH = 160
const TITLE_STRIP_HEIGHT = 40

/** Bounds a saved or computed rectangle may have at all (in DIPs). */
const COORDINATE_LIMIT = 100_000

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

const overlap = (a: Rect, b: Rect) => {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

/** Distance from a rectangle's centre to the nearest point of `area`. */
const distanceTo = (rect: Rect, area: Rect) => {
  const cx = rect.x + rect.width / 2
  const cy = rect.y + rect.height / 2
  const dx = Math.max(area.x - cx, 0, cx - (area.x + area.width))
  const dy = Math.max(area.y - cy, 0, cy - (area.y + area.height))
  return Math.hypot(dx, dy)
}

/** The display a rectangle is mostly on, or the nearest one if it is on none. */
export function displayFor<D extends DisplayArea>(rect: Rect, displays: readonly D[]): D | null {
  let best: D | null = null
  let bestOverlap = 0
  for (const display of displays) {
    const area = overlap(rect, display.workArea)
    if (area > bestOverlap) {
      best = display
      bestOverlap = area
    }
  }
  if (best !== null) return best
  let nearest: D | null = null
  let nearestDistance = Number.POSITIVE_INFINITY
  for (const display of displays) {
    const distance = distanceTo(rect, display.workArea)
    if (distance < nearestDistance) {
      nearest = display
      nearestDistance = distance
    }
  }
  return nearest
}

/**
 * Fits saved bounds to the displays connected now: at least the minimum size and at most the
 * display's work area; a window whose title strip is off its display (a display removed, a
 * resolution change, coordinates from another setup) moves fully onto the display it is
 * mostly on, or the nearest one. A window that is still reachable stays where it was, also
 * across displays and at negative coordinates (displays left of or above the primary one).
 */
export function clampToDisplays(bounds: Rect, displays: readonly DisplayArea[]): Rect {
  const sized = {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.max(MIN_WINDOW_SIZE.width, Math.round(bounds.width)),
    height: Math.max(MIN_WINDOW_SIZE.height, Math.round(bounds.height)),
  }
  // Kept where it was if its title strip can be grabbed on any display (sized to fit that
  // display): a window may hang down onto a display below or beside the one with its title.
  for (const { workArea: area } of displays) {
    const width = Math.min(sized.width, area.width)
    const height = Math.min(sized.height, area.height)
    const visibleWidth = Math.min(sized.x + width, area.x + area.width) - Math.max(sized.x, area.x)
    const titleOnDisplay =
      sized.y >= area.y && sized.y + Math.min(TITLE_STRIP_HEIGHT, height) <= area.y + area.height
    if (visibleWidth >= Math.min(MIN_VISIBLE_WIDTH, width) && titleOnDisplay) {
      return { ...sized, width, height }
    }
  }
  const display = displayFor(sized, displays)
  if (display === null) return sized
  const area = display.workArea
  const width = Math.min(sized.width, area.width)
  const height = Math.min(sized.height, area.height)
  return {
    x: clamp(sized.x, area.x, area.x + area.width - width),
    y: clamp(sized.y, area.y, area.y + area.height - height),
    width,
    height,
  }
}

/**
 * A new window's bounds over the window it opens from (Cmd/Ctrl+N): the same size, offset
 * down and right. If that leaves the display's work area, it starts again at the area's
 * top-left corner. Undefined (the default size, centred) when there is no display to go by.
 */
export function cascadeBounds(from: Rect, displays: readonly DisplayArea[]): Rect | undefined {
  const display = displayFor(from, displays)
  if (display === null) return undefined
  const area = display.workArea
  const width = Math.min(Math.max(from.width, MIN_WINDOW_SIZE.width), area.width)
  const height = Math.min(Math.max(from.height, MIN_WINDOW_SIZE.height), area.height)
  const next = { x: from.x + CASCADE_OFFSET, y: from.y + CASCADE_OFFSET, width, height }
  const fits =
    next.x >= area.x &&
    next.y >= area.y &&
    next.x + width <= area.x + area.width &&
    next.y + height <= area.y + area.height
  return fits ? next : { x: area.x, y: area.y, width, height }
}

/** Whether a stored rectangle is plausible at all (finite integers, a positive size). */
export function isPlausibleRect(rect: Rect): boolean {
  return (
    [rect.x, rect.y, rect.width, rect.height].every(
      (value) => Number.isInteger(value) && Math.abs(value) <= COORDINATE_LIMIT,
    ) &&
    rect.width > 0 &&
    rect.height > 0
  )
}

/** A window as far as its placement goes (structurally a `BrowserWindow`). */
export interface PlacedWindow {
  getNormalBounds(): Rect
  isMaximized(): boolean
  isFullScreen(): boolean
}

/** A window's placement now, for the saved session. */
export function placementOf(win: PlacedWindow): WindowPlacement {
  const { x, y, width, height } = win.getNormalBounds()
  return {
    bounds: { x, y, width, height },
    state: win.isFullScreen() ? 'fullscreen' : win.isMaximized() ? 'maximized' : 'normal',
  }
}

/**
 * Calls `onChange` whenever the window is moved, resized, maximized or restored, or enters
 * or leaves full screen. Returns the stop function.
 */
export function watchPlacement(win: Pick<BrowserWindow, 'on' | 'off'>, onChange: () => void) {
  win.on('resize', onChange)
  win.on('move', onChange)
  win.on('maximize', onChange)
  win.on('unmaximize', onChange)
  win.on('enter-full-screen', onChange)
  win.on('leave-full-screen', onChange)
  return () => {
    win.off('resize', onChange)
    win.off('move', onChange)
    win.off('maximize', onChange)
    win.off('unmaximize', onChange)
    win.off('enter-full-screen', onChange)
    win.off('leave-full-screen', onChange)
  }
}
