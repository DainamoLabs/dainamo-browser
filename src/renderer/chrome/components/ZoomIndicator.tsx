import { ZoomIn, ZoomOut } from 'lucide-react'
import type { TabId } from '@shared/ipc/contract'
import { bridge } from '../bridge'

/** Shown in the address bar while the page is zoomed; a click goes back to 100%. */
export function ZoomIndicator({
  tabId,
  percent,
}: {
  readonly tabId: TabId
  readonly percent: number
}) {
  const Icon = percent > 100 ? ZoomIn : ZoomOut
  return (
    <button
      type="button"
      data-testid="zoom-indicator"
      aria-label={`Zoom ${percent}%. Reset to 100%`}
      title={`Zoom: ${percent}% (click to reset)`}
      className="flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] text-text-muted transition-colors duration-100 hover:bg-surface-3 hover:text-text"
      onClick={() => {
        bridge.tabs.zoom(tabId, 'reset').catch((error: unknown) => {
          console.error('[zoom] reset failed', { tabId }, error)
        })
      }}
    >
      <Icon size={13} strokeWidth={1.75} aria-hidden="true" />
      {percent}%
    </button>
  )
}
