import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { Plus } from 'lucide-react'
import type { TabId, TabState } from '@shared/ipc/contract'
import { bridge } from '../bridge'
import { activateTab, createTab } from '../state/tab-actions'
import { useTabs } from '../state/tabs'
import { useWindowState } from '../state/window-state'
import { PINNED_TAB_WIDTH, Tab, TAB_MAX_WIDTH } from './Tab'
import {
  computeDragOffset,
  computeDropIndex,
  dragGroup,
  exceedsDragThreshold,
  moveItem,
  type TabSlot,
} from './tab-drag'

/** Gap between tabs, in CSS px (matches `gap-0.5`). */
const TAB_GAP = 2
const REORDER_ANIMATION_MS = 150

/** A primary-button press on a tab that may turn into a drag. Lives in a ref, not state. */
interface Press {
  readonly pointerId: number
  readonly tabId: TabId
  /** Displayed tab order when the press started. */
  readonly order: readonly TabId[]
  readonly fromIndex: number
  readonly startX: number
  readonly startY: number
  /** The run of tabs it can move within (pinned or not, D-055); `end` is exclusive. */
  readonly group: { readonly start: number; readonly end: number }
  /** Measured when the press crosses the drag threshold: the group's tabs only. */
  slots: TabSlot[] | null
  toIndex: number
}

/** What the strip renders while a drag is in progress. */
interface DragPreview {
  readonly tabId: TabId
  readonly order: readonly TabId[]
  readonly fromIndex: number
  readonly toIndex: number
  readonly offset: number
}

/**
 * The order shown after a drop until the main process's snapshot reflects the move, so the
 * tab doesn't flash back to its old place. It is ignored once a newer snapshot arrives after
 * the move was acknowledged, or if the set of tabs changes.
 */
interface PendingOrder {
  readonly order: readonly TabId[]
  readonly settled: boolean
  /** The snapshot's tab list when the move was acknowledged. */
  readonly tabsAtSettle: readonly TabState[] | null
}

/** Where a released tab was drawn, so it can glide into its slot instead of jumping. */
interface Settle {
  readonly tabId: TabId
  readonly left: number
}

function settleFrom(elements: ReadonlyMap<TabId, HTMLElement>, current: Press): Settle | null {
  const element = elements.get(current.tabId)
  if (current.slots === null || element === undefined) return null
  return { tabId: current.tabId, left: element.getBoundingClientRect().left }
}

function isSameSet(a: readonly TabId[], b: readonly TabId[]): boolean {
  if (a.length !== b.length) return false
  const ids = new Set(a)
  return b.every((id) => ids.has(id))
}

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * The tab strip in the title bar: tabs plus the new-tab button. It renders the main
 * process's snapshot and sends intents; the only local state is the drag preview.
 * Empty space in and around the strip stays part of the window drag region.
 */
export function TabStrip() {
  const tabs = useTabs((s) => s.tabs)
  const activeTabId = useTabs((s) => s.activeTabId)
  const isWindowFocused = useWindowState((s) => s.isFocused)

  const stripRef = useRef<HTMLDivElement>(null)
  const tabElements = useRef(new Map<TabId, HTMLDivElement>())
  const press = useRef<Press | null>(null)
  /** Where a dropped or cancelled tab was drawn, so it can glide into its slot. */
  const settle = useRef<Settle | null>(null)
  const [drag, setDrag] = useState<DragPreview | null>(null)
  const [pending, setPending] = useState<PendingOrder | null>(null)

  const snapshotOrder = tabs.map((tab) => tab.id)
  const pendingApplies =
    pending !== null &&
    isSameSet(pending.order, snapshotOrder) &&
    (!pending.settled || pending.tabsAtSettle === tabs)
  const baseOrder = pendingApplies ? pending.order : snapshotOrder
  // A drag is only shown while the same tabs exist; a tab opening or closing mid-drag
  // drops the preview (and the drop is then ignored).
  const activeDrag = drag !== null && isSameSet(drag.order, snapshotOrder) ? drag : null
  const displayOrder =
    activeDrag === null
      ? baseOrder
      : moveItem(activeDrag.order, activeDrag.fromIndex, activeDrag.toIndex)
  const tabsById = new Map(tabs.map((tab) => [tab.id, tab]))
  const displayTabs = displayOrder.flatMap((id) => tabsById.get(id) ?? [])

  const cancelDrag = useCallback(() => {
    const current = press.current
    press.current = null
    if (current !== null) settle.current = settleFrom(tabElements.current, current)
    setDrag(null)
    const strip = stripRef.current
    if (current !== null && strip?.hasPointerCapture(current.pointerId) === true) {
      strip.releasePointerCapture(current.pointerId)
    }
  }, [])

  const isDragging = drag !== null
  useEffect(() => {
    if (!isDragging) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        cancelDrag()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [isDragging, cancelDrag])

  // Keep the active tab visible when the strip overflows.
  useEffect(() => {
    if (activeTabId === null) return
    tabElements.current.get(activeTabId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeTabId])

  // While dragging, slide the tabs that make room instead of letting them jump (FLIP).
  const lastLefts = useRef(new Map<TabId, number>())
  const displayKey = displayOrder.join(',')
  const draggedId = activeDrag?.tabId ?? null
  useLayoutEffect(() => {
    const lefts = lastLefts.current
    const animate = !prefersReducedMotion()
    if (draggedId === null) {
      lefts.clear()
      const settling = settle.current
      settle.current = null
      const element = settling === null ? undefined : tabElements.current.get(settling.tabId)
      if (settling === null || element === undefined || !animate) return
      const delta = settling.left - element.getBoundingClientRect().left
      if (Math.abs(delta) > 0.5) {
        element.animate([{ transform: `translateX(${delta}px)` }, { transform: 'translateX(0)' }], {
          duration: REORDER_ANIMATION_MS,
          easing: 'cubic-bezier(0.2, 0, 0, 1)',
        })
      }
      return
    }
    for (const [id, element] of tabElements.current) {
      if (id === draggedId) continue
      for (const animation of element.getAnimations()) animation.cancel()
      const left = element.getBoundingClientRect().left
      const previous = lefts.get(id)
      lefts.set(id, left)
      if (animate && previous !== undefined && Math.abs(previous - left) > 0.5) {
        element.animate(
          [{ transform: `translateX(${previous - left}px)` }, { transform: 'translateX(0)' }],
          { duration: REORDER_ANIMATION_MS, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
        )
      }
    }
  }, [displayKey, draggedId])

  const handleTabPointerDown = (tab: TabState, event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || press.current !== null) return
    if (tab.id !== activeTabId) activateTab(tab.id)
    const strip = stripRef.current
    if (strip === null) return
    // Capture on the strip, which never moves, so the preview can reorder the tab nodes.
    strip.setPointerCapture(event.pointerId)
    const fromIndex = displayOrder.indexOf(tab.id)
    press.current = {
      pointerId: event.pointerId,
      tabId: tab.id,
      order: displayOrder,
      fromIndex,
      startX: event.clientX,
      startY: event.clientY,
      group: dragGroup(
        displayOrder.map((id) => tabsById.get(id)?.isPinned === true),
        fromIndex,
      ),
      slots: null,
      toIndex: fromIndex,
    }
  }

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = press.current
    if (current?.pointerId !== event.pointerId) return
    const deltaX = event.clientX - current.startX
    if (current.slots === null) {
      if (!exceedsDragThreshold(deltaX, event.clientY - current.startY)) return
      current.slots = current.order.slice(current.group.start, current.group.end).map((id) => {
        const rect = tabElements.current.get(id)?.getBoundingClientRect()
        return { left: rect?.left ?? 0, width: rect?.width ?? 0 }
      })
    }
    // Geometry within the group, so a tab never crosses between pinned and unpinned tabs.
    const { start } = current.group
    const input = { slots: current.slots, fromIndex: current.fromIndex - start, deltaX }
    const groupIndex = computeDropIndex(input)
    current.toIndex = start + groupIndex
    setDrag({
      tabId: current.tabId,
      order: current.order,
      fromIndex: current.fromIndex,
      toIndex: current.toIndex,
      offset: computeDragOffset(input, groupIndex),
    })
  }

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const current = press.current
    if (current?.pointerId !== event.pointerId) return
    press.current = null
    settle.current = settleFrom(tabElements.current, current)
    setDrag(null)
    const { tabId, fromIndex, toIndex, order } = current
    if (current.slots === null || toIndex === fromIndex) return
    // The tabs changed under the drag: the computed index no longer means anything.
    if (
      !isSameSet(
        order,
        useTabs.getState().tabs.map((tab) => tab.id),
      )
    )
      return

    const next: PendingOrder = {
      order: moveItem(order, fromIndex, toIndex),
      settled: false,
      tabsAtSettle: null,
    }
    setPending(next)
    bridge.tabs
      .move(tabId, toIndex)
      .then(() => {
        setPending((p) =>
          p === next ? { ...next, settled: true, tabsAtSettle: useTabs.getState().tabs } : p,
        )
      })
      .catch((error: unknown) => {
        console.error('[tabs] move failed', { tabId, toIndex }, error)
        setPending((p) => (p === next ? null : p))
      })
  }

  const handleTabKeyDown = (tab: TabState, event: KeyboardEvent<HTMLDivElement>) => {
    const index = displayOrder.indexOf(tab.id)
    let target: TabId | undefined
    switch (event.key) {
      case 'ArrowLeft':
        target = displayOrder[index - 1]
        break
      case 'ArrowRight':
        target = displayOrder[index + 1]
        break
      case 'Home':
        target = displayOrder[0]
        break
      case 'End':
        target = displayOrder[displayOrder.length - 1]
        break
      case 'Enter':
      case ' ':
        target = tab.id
        break
      default:
        return
    }
    event.preventDefault()
    if (target === undefined) return
    if (target !== activeTabId) activateTab(target)
    tabElements.current.get(target)?.focus()
  }

  return (
    <div className="flex h-full min-w-0 flex-1 items-center">
      <div
        ref={stripRef}
        role="tablist"
        aria-label="Tabs"
        aria-orientation="horizontal"
        data-testid="tab-strip"
        className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
        style={{
          flex: `0 1 ${displayTabs.reduce((sum, tab) => sum + (tab.isPinned ? PINNED_TAB_WIDTH : TAB_MAX_WIDTH), 0) + Math.max(0, displayTabs.length - 1) * TAB_GAP}px`,
        }}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={cancelDrag}
        onLostPointerCapture={(event) => {
          if (press.current?.pointerId === event.pointerId) cancelDrag()
        }}
      >
        {displayTabs.map((tab) => (
          <Tab
            key={tab.id}
            tab={tab}
            isActive={tab.id === activeTabId}
            isWindowFocused={isWindowFocused}
            dragOffset={activeDrag?.tabId === tab.id ? activeDrag.offset : null}
            elementRef={(element) => {
              if (element === null) tabElements.current.delete(tab.id)
              else tabElements.current.set(tab.id, element)
            }}
            onPointerDown={(event) => {
              handleTabPointerDown(tab, event)
            }}
            onKeyDown={(event) => {
              handleTabKeyDown(tab, event)
            }}
          />
        ))}
      </div>
      <button
        type="button"
        aria-label="New tab"
        title="New tab"
        data-testid="new-tab-button"
        className="app-no-drag ml-1 flex size-7 shrink-0 items-center justify-center rounded-lg text-text-muted transition-colors duration-100 hover:bg-surface-3/60 hover:text-text"
        onClick={createTab}
      >
        <Plus size={16} strokeWidth={1.75} />
      </button>
    </div>
  )
}
