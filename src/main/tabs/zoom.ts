import type { ZoomDirection } from '@shared/ipc/contract'

/** Chrome's zoom steps, in percent. */
export const ZOOM_STEPS = [
  25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500,
] as const

/**
 * The zoom factor after one step from `factor` (1 = 100%). A factor between steps (set by
 * pinch zoom, say) moves to the next step in that direction; the ends stay where they are.
 */
export function nextZoomFactor(factor: number, direction: ZoomDirection): number {
  if (direction === 'reset' || !Number.isFinite(factor)) return 1
  const percent = factor * 100
  // A little tolerance: factors round-trip through Chromium's zoom levels inexactly.
  const step =
    direction === 'in'
      ? ZOOM_STEPS.find((candidate) => candidate > percent + 0.5)
      : ZOOM_STEPS.findLast((candidate) => candidate < percent - 0.5)
  const fallback = direction === 'in' ? ZOOM_STEPS.at(-1) : ZOOM_STEPS[0]
  return (step ?? fallback ?? 100) / 100
}

/** A zoom factor as the whole percentage the UI shows. */
export function zoomPercentOf(factor: number): number {
  if (!Number.isFinite(factor) || factor <= 0) return 100
  return Math.min(1000, Math.max(1, Math.round(factor * 100)))
}
