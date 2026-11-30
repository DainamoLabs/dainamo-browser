import { TITLE_BAR_HEIGHT } from '@shared/window-chrome'
import { useWindowState } from '../state/window-state'
import { TabStrip } from './TabStrip'

/**
 * The window's top strip. It is a drag region laid out around the native window controls
 * using the Window Controls Overlay rectangle: on macOS it starts after the traffic lights,
 * on Windows/Linux it ends before the caption buttons. It holds the tab strip; tabs and
 * buttons opt out of dragging, empty space keeps moving the window.
 */
export function TitleBar() {
  const isFullScreen = useWindowState((s) => s.isFullScreen)

  return (
    <header
      data-testid="title-bar"
      className="app-drag flex shrink-0 border-b border-border bg-surface-0"
      style={{ height: TITLE_BAR_HEIGHT }}
    >
      {/* The usable strip between the native controls (the titlebar-area rectangle). */}
      <div
        data-testid="title-bar-area"
        className="flex h-full min-w-0 items-center px-2"
        style={
          isFullScreen
            ? { width: '100%' }
            : {
                marginLeft: 'env(titlebar-area-x, 0px)',
                width: 'env(titlebar-area-width, 100%)',
              }
        }
      >
        <TabStrip />
      </div>
    </header>
  )
}
