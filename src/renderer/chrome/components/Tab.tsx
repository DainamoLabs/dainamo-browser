import type { CSSProperties, KeyboardEvent, PointerEvent, Ref } from 'react'
import { ScreenShare, Volume2, VolumeX, X } from 'lucide-react'
import type { TabGroupState, TabState } from '@shared/ipc/contract'
import { cx } from '../../ui/cx'
import { useScreenShare } from '../state/screen-share'
import { closeTab, setTabMuted, showTabContextMenu } from '../state/tab-actions'
import { TabIcon } from './TabIcon'
import { tabDisplayTitle } from './tab-title'

/** Width bounds of one tab, in CSS px. The strip sizes itself from TAB_MAX_WIDTH. */
export const TAB_MAX_WIDTH = 240
export const TAB_MIN_WIDTH = 44
/** A pinned tab's fixed width: its icon only (D-055). */
export const PINNED_TAB_WIDTH = 40

/** Marks a tab whose page shares the screen, a window or a tab (D-158). */
function SharingBadge() {
  return (
    <span
      data-testid="tab-sharing-badge"
      className="absolute -top-1 -right-1.5 flex size-3 items-center justify-center rounded-full bg-accent text-accent-contrast"
    >
      <ScreenShare size={8} strokeWidth={2.5} aria-label="Sharing your screen" role="img" />
    </span>
  )
}

/** Marks a tab that another tab's page captures (D-158). */
function CapturedBadge() {
  return (
    <span
      data-testid="tab-captured-badge"
      className="absolute -top-1 -right-1.5 flex size-3 items-center justify-center rounded-full bg-surface-1 text-accent ring-1 ring-accent"
    >
      <ScreenShare size={8} strokeWidth={2.5} aria-label="Shared with a site" role="img" />
    </span>
  )
}

/** The badge a tab shows: sharing outranks being shared. */
function ShareBadge({ sharing, captured }: { sharing: boolean; captured: boolean }) {
  if (sharing) return <SharingBadge />
  return captured ? <CapturedBadge /> : null
}

/** Fades long titles out at the right edge instead of cutting them with an ellipsis. */
const titleFade: CSSProperties = {
  maskImage: 'linear-gradient(to right, #000 calc(100% - 20px), transparent)',
}

interface TabProps {
  readonly tab: TabState
  readonly isActive: boolean
  readonly isWindowFocused: boolean
  /** The tab's group, for the line in its colour under the tab (D-064). */
  readonly group: TabGroupState | null
  /** Horizontal offset while this tab is being dragged, or null. */
  readonly dragOffset: number | null
  /** Drawn faint: it is being dragged to another window. */
  readonly faded?: boolean
  readonly elementRef: Ref<HTMLDivElement>
  readonly onPointerDown: (event: PointerEvent<HTMLDivElement>) => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
}

/**
 * One tab. Widths below ~74px (container queries on the tab's content box) drop the title
 * and audio button; inactive tabs then show only their icon, the active tab keeps its
 * close button. Pinned tabs are always icon-only, without a close button (D-055).
 */
export function Tab({
  tab,
  isActive,
  isWindowFocused,
  group,
  dragOffset,
  faded = false,
  elementRef,
  onPointerDown,
  onKeyDown,
}: TabProps) {
  const title = tabDisplayTitle(tab)
  const isSharing = useScreenShare((store) =>
    store.state.shares.some((share) => share.tabId === tab.id),
  )
  const isCaptured = useScreenShare((store) =>
    store.state.captured.some((captured) => captured.tabId === tab.id),
  )
  const isDragging = dragOffset !== null
  const pinned = tab.isPinned
  const width = pinned
    ? { width: PINNED_TAB_WIDTH, minWidth: PINNED_TAB_WIDTH, maxWidth: PINNED_TAB_WIDTH }
    : { minWidth: TAB_MIN_WIDTH, maxWidth: TAB_MAX_WIDTH }

  return (
    <div
      ref={elementRef}
      role="tab"
      aria-selected={isActive}
      aria-busy={tab.isLoading}
      aria-label={pinned ? `${title} (pinned)` : undefined}
      tabIndex={isActive ? 0 : -1}
      title={title}
      data-testid="tab"
      data-tab-id={tab.id}
      data-active={isActive ? 'true' : 'false'}
      data-pinned={pinned ? 'true' : 'false'}
      data-muted={tab.isMuted ? 'true' : 'false'}
      data-group-id={group?.id}
      data-discarded={tab.isDiscarded ? 'true' : 'false'}
      data-sharing={isSharing ? 'true' : 'false'}
      data-captured={isCaptured ? 'true' : 'false'}
      className={cx(
        'group/tab app-no-drag @container relative flex h-[30px] items-center',
        pinned ? 'flex-none justify-center' : 'flex-[1_1_0]',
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
        // Dragged over other tabs: drawn solid so their titles do not show through.
        isDragging && 'z-10 border-border! bg-surface-2! shadow-md',
        faded && 'opacity-40',
      )}
      style={{
        ...width,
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
      {group !== null && (
        <span
          aria-hidden
          data-testid="tab-group-line"
          className="pointer-events-none absolute inset-x-2 bottom-px h-[2px] rounded-full"
          style={{ backgroundColor: `var(--group-${group.color})` }}
        />
      )}
      {pinned ? (
        <span className={cx('relative flex shrink-0', !isWindowFocused && 'opacity-70')}>
          <TabIcon tab={tab} />
          <ShareBadge sharing={isSharing} captured={isCaptured} />
          {(tab.isAudible || tab.isMuted) && (
            // A small badge: the pinned tab has no room for the audio button.
            <span
              data-testid="tab-audio-badge"
              className="absolute -right-1.5 -bottom-1 flex size-3 items-center justify-center rounded-full bg-surface-1 text-text-muted"
            >
              {tab.isMuted ? (
                <VolumeX size={9} strokeWidth={2.25} aria-label="Muted" role="img" />
              ) : (
                <Volume2 size={9} strokeWidth={2.25} aria-label="Playing audio" role="img" />
              )}
            </span>
          )}
        </span>
      ) : (
        <div className="flex w-full min-w-0 items-center gap-1.5 @max-[56px]:justify-center">
          <span
            className={cx(
              'relative flex shrink-0',
              (!isWindowFocused || tab.isDiscarded) && 'opacity-70',
              // Very narrow active tab: only the close button fits.
              isActive && '@max-[42px]:hidden',
            )}
          >
            <TabIcon tab={tab} />
            <ShareBadge sharing={isSharing} captured={isCaptured} />
          </span>
          <span
            data-testid="tab-title"
            className="min-w-0 flex-1 overflow-hidden whitespace-nowrap @max-[56px]:hidden"
            style={titleFade}
          >
            {title}
          </span>
          {(tab.isAudible || tab.isMuted) && <AudioButton tab={tab} />}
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
      )}
    </div>
  )
}

/** The speaker on a tab that plays (or was muted while playing): click to (un)mute. */
function AudioButton({ tab }: { readonly tab: TabState }) {
  const label = tab.isMuted ? 'Unmute tab' : 'Mute tab'
  const Icon = tab.isMuted ? VolumeX : Volume2
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      aria-pressed={tab.isMuted}
      title={label}
      data-testid="tab-audio"
      className={cx(
        'flex size-5 shrink-0 items-center justify-center rounded-md text-text-muted',
        'hover:bg-border-strong hover:text-text @max-[56px]:hidden',
      )}
      onPointerDown={(event) => {
        // Like close: neither activates nor starts dragging the tab.
        event.stopPropagation()
      }}
      onClick={(event) => {
        event.stopPropagation()
        setTabMuted(tab.id, !tab.isMuted)
      }}
    >
      <Icon size={14} strokeWidth={1.75} />
    </button>
  )
}
