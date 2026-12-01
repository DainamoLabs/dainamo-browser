import type { CSSProperties, KeyboardEvent, PointerEvent, Ref } from 'react'
import { Volume2, X } from 'lucide-react'
import type { TabState } from '@shared/ipc/contract'
import { cx } from '../../ui/cx'
import { closeTab, showTabContextMenu } from '../state/tab-actions'
import { TabIcon } from './TabIcon'
import { tabDisplayTitle } from './tab-title'

/** Width bounds of one tab, in CSS px. The strip sizes itself from TAB_MAX_WIDTH. */
export const TAB_MAX_WIDTH = 240
export const TAB_MIN_WIDTH = 44

/** Fades long titles out at the right edge instead of cutting them with an ellipsis. */
const titleFade: CSSProperties = {
  maskImage: 'linear-gradient(to right, #000 calc(100% - 20px), transparent)',
}

interface TabProps {
  readonly tab: TabState
  readonly isActive: boolean
  readonly isWindowFocused: boolean
  /** Horizontal offset while this tab is being dragged, or null. */
  readonly dragOffset: number | null
  readonly elementRef: Ref<HTMLDivElement>
  readonly onPointerDown: (event: PointerEvent<HTMLDivElement>) => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
}

/**
 * One tab. Widths below ~74px (container queries on the tab's content box) drop the title
 * and audio indicator; inactive tabs then show only their icon, the active tab keeps its
 * close button.
 */
export function Tab({
  tab,
  isActive,
  isWindowFocused,
  dragOffset,
  elementRef,
  onPointerDown,
  onKeyDown,
}: TabProps) {
  const title = tabDisplayTitle(tab)
  const isDragging = dragOffset !== null

  return (
    <div
      ref={elementRef}
      role="tab"
      aria-selected={isActive}
      aria-busy={tab.isLoading}
      tabIndex={isActive ? 0 : -1}
      title={title}
      data-testid="tab"
      data-tab-id={tab.id}
      data-active={isActive ? 'true' : 'false'}
      className={cx(
        'group/tab app-no-drag @container relative flex h-[30px] flex-[1_1_0] items-center',
        'rounded-lg border px-2 text-[12px] focus-visible:-outline-offset-2',
        isActive
          ? 'border-border bg-surface-2'
          : 'border-transparent transition-colors duration-100 hover:bg-surface-3/60',
        isActive
          ? isWindowFocused
            ? 'text-text'
            : 'text-text-muted'
          : isWindowFocused
            ? 'text-text-muted'
            : 'text-text-subtle',
        isDragging && 'z-10',
      )}
      style={{
        minWidth: TAB_MIN_WIDTH,
        maxWidth: TAB_MAX_WIDTH,
        ...(isDragging ? { transform: `translateX(${dragOffset}px)` } : {}),
      }}
      onPointerDown={onPointerDown}
      onMouseDown={(event) => {
        // Stops middle-button autoscroll from starting on the tab.
        if (event.button === 1) event.preventDefault()
      }}
      onAuxClick={(event) => {
        if (event.button === 1) closeTab(tab.id)
      }}
      onContextMenu={(event) => {
        // Main shows the tab menu (native) instead of the browser UI's edit menu.
        event.preventDefault()
        showTabContextMenu(tab.id)
      }}
      onKeyDown={onKeyDown}
    >
      <div className="flex w-full min-w-0 items-center gap-1.5 @max-[56px]:justify-center">
        <span
          className={cx(
            'flex shrink-0',
            !isWindowFocused && 'opacity-70',
            // Very narrow active tab: only the close button fits.
            isActive && '@max-[42px]:hidden',
          )}
        >
          <TabIcon tab={tab} />
        </span>
        <span
          data-testid="tab-title"
          className="min-w-0 flex-1 overflow-hidden whitespace-nowrap @max-[56px]:hidden"
          style={titleFade}
        >
          {title}
        </span>
        {tab.isAudible && (
          <Volume2
            size={14}
            strokeWidth={1.75}
            role="img"
            aria-label="Playing audio"
            className="shrink-0 text-text-muted @max-[56px]:hidden"
          />
        )}
        <button
          type="button"
          tabIndex={-1}
          aria-label="Close tab"
          data-testid="tab-close"
          className={cx(
            'flex size-5 shrink-0 items-center justify-center rounded-md text-text-muted',
            'transition-opacity duration-100 hover:bg-border-strong hover:text-text',
            isActive ? 'opacity-100' : 'opacity-0 group-hover/tab:opacity-100 @max-[56px]:hidden',
          )}
          onPointerDown={(event) => {
            // Pressing close must neither activate nor start dragging the tab.
            event.stopPropagation()
          }}
          onClick={(event) => {
            event.stopPropagation()
            closeTab(tab.id)
          }}
        >
          <X size={14} strokeWidth={2} />
        </button>
      </div>
    </div>
  )
}
