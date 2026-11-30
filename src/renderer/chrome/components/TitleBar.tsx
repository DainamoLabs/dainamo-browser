import { TITLE_BAR_HEIGHT } from '@shared/window-chrome'
import { DainamoMark } from '../../ui/brand/DainamoMark'
import { useWindowState } from '../state/window-state'

/**
 * The window's top strip. It is a drag region laid out around the native window controls
 * using the Window Controls Overlay rectangle: on macOS it starts after the traffic lights,
 * on Windows/Linux it ends before the caption buttons.
 * The tab strip moves in here in M2.
 */
export function TitleBar() {
  const isFocused = useWindowState((s) => s.isFocused)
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
        className="flex h-full items-center gap-2 px-3"
        style={
          isFullScreen
            ? { width: '100%' }
            : {
                marginLeft: 'env(titlebar-area-x, 0px)',
                width: 'env(titlebar-area-width, 100%)',
              }
        }
      >
        <DainamoMark size={18} className={isFocused ? '' : 'opacity-60'} />
        <span className={isFocused ? 'text-text-muted' : 'text-text-subtle'}>Dainamo Browser</span>
      </div>
    </header>
  )
}
