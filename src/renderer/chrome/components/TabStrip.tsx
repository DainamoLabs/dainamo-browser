import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { Plus } from 'lucide-react'
import type { TabDragSubject, TabId, TabStripLayout, TabState } from '@shared/ipc/contract'
import {
  groupDropAt,
  groupMarkerX,
  insertionAt,
  markerX,
  tabDropAt,
  type DropItem,
} from '@shared/tab-drop'
import { bridge } from '../bridge'
import {
  barTargetAt,
  dropOnBar,
  resetTabBarDrop,
  setTabBarDrop,
  setTabDragOverOwnWindow,
} from '../state/bar-drop'
import { useBookmarksBar } from '../state/bookmarks-bar'
import { activateTab, createTab } from '../state/tab-actions'
import { useTabs } from '../state/tabs'
import { useWindowState } from '../state/window-state'
import { PINNED_TAB_WIDTH, Tab, TAB_MAX_WIDTH } from './Tab'
import { TabGroupChip } from './TabGroupChip'
import {
  exceedsDragThreshold,
  isDetached,
  snapshotFacts,
  stripItems,
  type StripItem,
} from './tab-drag'

/** Gap between tabs, in CSS px (matches `gap-0.5`). */
const TAB_GAP = 2
/** A chip's width for the strip's size estimate (it sizes itself). */
const CHIP_ESTIMATE = 72

/** A press on a tab or chip that may become a drag. Lives in a ref, not state. */
interface Press {
  readonly pointerId: number
  readonly subject: TabDragSubject
  readonly startX: number
  readonly startY: number
  /** Measured when the press becomes a drag: the other items, and the dragged extent. */
  drag: {
    readonly items: readonly DropItem[]
    readonly from: { readonly left: number; readonly right: number }
    readonly strip: DOMRect
  } | null
  /** The drag left the strip: main follows the pointer (D-065). */
  detached: boolean
}

/** What the strip renders while a drag is in progress. */
interface DragView {
  readonly subject: TabDragSubject
  /** How far the dragged item is drawn from its place (0 once detached). */
  readonly offset: number
  /** Where the insertion marker is, in px from the strip's container; null: none. */
  readonly marker: number | null
  readonly detached: boolean
}

const keyOf = (subject: TabDragSubject) =>
  subject.kind === 'tab' ? `tab:${String(subject.tabId)}` : `group:${String(subject.groupId)}`
const itemKey = (item: StripItem) =>
  item.kind === 'tab' ? `tab:${String(item.tab.id)}` : `group:${String(item.group.id)}`

function report(action: string, details: object) {
  return (error: unknown) => {
    console.error(`[tabs] ${action} failed`, details, error)
  }
}

/**
 * Tells main where the strip draws its tabs and chips (client CSS px), so drags from other
 * windows can drop here (D-065). Only a changed layout is sent.
 */
function reportLayout(
  strip: HTMLElement | null,
  container: HTMLElement | null,
  last: { current: string },
): void {
  if (strip === null || container === null) return
  const stripRect = strip.getBoundingClientRect()
  const items: TabStripLayout['items'][number][] = []
  for (const element of strip.querySelectorAll<HTMLElement>('[data-strip-item]')) {
    const [kind, id] = (element.dataset.stripItem ?? '').split(':')
    const rect = element.getBoundingClientRect()
    items.push({
      kind: kind === 'group' ? 'group' : 'tab',
      id: Number(id),
      left: rect.left,
      width: rect.width,
    })
  }
  const layout: TabStripLayout = {
    left: stripRect.left,
    top: stripRect.top,
    right: container.getBoundingClientRect().right,
    bottom: stripRect.bottom,
    items,
  }
  const serialized = JSON.stringify(layout)
  if (serialized === last.current) return
  last.current = serialized
  bridge.tabs.setStripLayout(layout).catch(report('report strip layout', {}))
}

/**
 * The tab strip in the title bar: group chips, tabs and the new-tab button. It renders the
 * main process's snapshot and sends intents; the only local state is a drag in progress and
 * the group name being edited. Empty space in and around the strip stays part of the window
 * drag region.
 *
 * Dragging (D-064, D-065): a tab or a group's chip follows the pointer along the strip and a
 * marker shows where it would land; dropping asks main to move it there (main decides pinning
 * and groups by the shared rules of `@shared/tab-drop`). Dragged away from the strip, it
 * leaves it: main follows the pointer over every window and the drop lands in the strip under
 * it, or in a new window. Esc cancels. A tab released over this window's bookmarks bar is
 * bookmarked there instead and does not move (D-075).
 */
export function TabStrip() {
  const tabs = useTabs((s) => s.tabs)
  const groups = useTabs((s) => s.groups)
  const activeTabId = useTabs((s) => s.activeTabId)
  const isWindowFocused = useWindowState((s) => s.isFocused)

  const containerRef = useRef<HTMLDivElement>(null)
  const stripRef = useRef<HTMLDivElement>(null)
  const elements = useRef(new Map<string, HTMLElement>())
  const press = useRef<Press | null>(null)
  const [drag, setDrag] = useState<DragView | null>(null)
  /** Where main shows a drag from anywhere would drop here (px from the container). */
  const [remoteMarker, setRemoteMarker] = useState<number | null>(null)
  const [editingGroup, setEditingGroup] = useState<number | null>(null)

  const items = stripItems(tabs, groups)
  const visibleTabs = items.flatMap((item) => (item.kind === 'tab' ? [item.tab] : []))
  const visibleOrder = visibleTabs.map((tab) => tab.id)

  const containerLeft = () => containerRef.current?.getBoundingClientRect().left ?? 0

  const endPress = useCallback(() => {
    const current = press.current
    press.current = null
    setDrag(null)
    resetTabBarDrop()
    const strip = stripRef.current
    if (current !== null && strip?.hasPointerCapture(current.pointerId) === true) {
      strip.releasePointerCapture(current.pointerId)
    }
    return current
  }, [])

  const cancelDrag = useCallback(() => {
    const current = endPress()
    if (current?.detached === true) bridge.tabs.dragCancel().catch(report('cancel drag', {}))
  }, [endPress])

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

  // Main's side of drags between windows, and the chip menu's "Rename".
  useEffect(() => {
    const stopMarker = bridge.tabs.onDragMarker((x) => {
      setRemoteMarker(x === null ? null : x - containerLeft())
    })
    const stopEnded = bridge.tabs.onDragEnded(() => {
      endPress()
      setRemoteMarker(null)
    })
    // The bar shows a tab's drop only while this window is the one under the pointer (D-086).
    const stopOverOwn = bridge.tabs.onDragOverOwnWindow((over) => {
      if (press.current?.detached === true) setTabDragOverOwnWindow(over)
    })
    const stopEdit = bridge.tabGroups.onEdit((groupId) => {
      setEditingGroup(groupId)
    })
    return () => {
      stopMarker()
      stopEnded()
      stopOverOwn()
      stopEdit()
    }
  }, [endPress])

  // Keep the active tab visible when the strip overflows.
  useEffect(() => {
    if (activeTabId === null) return
    elements.current
      .get(`tab:${String(activeTabId)}`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeTabId])

  // Tell main where the strip draws what, so drags from other windows can drop here.
  const lastLayout = useRef('')
  useLayoutEffect(() => {
    reportLayout(stripRef.current, containerRef.current, lastLayout)
  })
  useEffect(() => {
    const strip = stripRef.current
    if (strip === null) return
    const update = () => {
      reportLayout(strip, containerRef.current, lastLayout)
    }
    const observer = new ResizeObserver(update)
    observer.observe(strip)
    strip.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      strip.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [])

  const startPress = (
    subject: TabDragSubject,
    event: PointerEvent<HTMLElement>,
    capture: boolean,
  ) => {
    if (event.button !== 0 || press.current !== null) return
    press.current = {
      pointerId: event.pointerId,
      subject,
      startX: event.clientX,
      startY: event.clientY,
      drag: null,
      detached: false,
    }
    // A tab captures at once (it activates on press); a chip only once it is dragged, so a
    // click still reaches it.
    if (capture) stripRef.current?.setPointerCapture(event.pointerId)
  }

  /** The keys of what a drag of `subject` carries: a tab, or a chip and its shown tabs. */
  const draggedKeys = (subject: TabDragSubject): Set<string> => {
    if (subject.kind === 'tab') return new Set([keyOf(subject)])
    return new Set([
      keyOf(subject),
      ...items.flatMap((item) =>
        item.kind === 'tab' && item.tab.groupId === subject.groupId ? [itemKey(item)] : [],
      ),
    ])
  }

  const beginDrag = (current: Press) => {
    const strip = stripRef.current
    if (strip === null) return false
    if (!strip.hasPointerCapture(current.pointerId)) strip.setPointerCapture(current.pointerId)
    const dragged = draggedKeys(current.subject)
    const others: DropItem[] = []
    let left = Number.POSITIVE_INFINITY
    let right = Number.NEGATIVE_INFINITY
    for (const item of items) {
      const key = itemKey(item)
      const rect = elements.current.get(key)?.getBoundingClientRect()
      if (rect === undefined) continue
      if (dragged.has(key)) {
        left = Math.min(left, rect.left)
        right = Math.max(right, rect.right)
      } else {
        const id = item.kind === 'tab' ? item.tab.id : item.group.id
        others.push({ kind: item.kind, id, left: rect.left, width: rect.width })
      }
    }
    if (!Number.isFinite(left)) return false
    current.drag = { items: others, from: { left, right }, strip: strip.getBoundingClientRect() }
    return true
  }

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = press.current
    if (current?.pointerId !== event.pointerId) return
    const dx = event.clientX - current.startX
    if (current.drag === null) {
      if (!exceedsDragThreshold(dx, event.clientY - current.startY)) return
      if (!beginDrag(current)) return
    }
    const { drag: measured } = current
    if (measured === null) return
    if (current.detached) {
      // Over this window's bookmarks bar, a tab would be bookmarked there (D-075).
      if (current.subject.kind === 'tab') {
        setTabBarDrop(barTargetAt(event.clientX, event.clientY))
      }
      return
    }
    if (isDetached(measured.strip, event.clientY)) {
      current.detached = true
      setDrag({ subject: current.subject, offset: 0, marker: null, detached: true })
      bridge.tabs.dragDetach(current.subject).catch((error: unknown) => {
        report('detach drag', current.subject)(error)
        endPress()
      })
      return
    }
    // Along the strip: the item follows the pointer within the strip's bounds.
    const offset = Math.min(
      measured.strip.right - measured.from.right,
      Math.max(measured.strip.left - measured.from.left, dx),
    )
    const x = event.clientX
    const marker =
      current.subject.kind === 'tab'
        ? markerX(measured.items, insertionAt(measured.items, x), measured.strip.left)
        : groupMarkerX(
            measured.items,
            x,
            snapshotFacts(tabs, groups),
            current.subject.groupId,
            measured.strip.left,
          )
    setDrag({ subject: current.subject, offset, marker: marker - containerLeft(), detached: false })
  }

  const dropAlongStrip = (current: Press, x: number) => {
    const measured = current.drag
    if (measured === null) return
    const state = useTabs.getState()
    const facts = snapshotFacts(state.tabs, state.groups)
    const { subject } = current
    if (subject.kind === 'group') {
      const toIndex = groupDropAt(measured.items, x, facts, subject.groupId)
      bridge.tabGroups.move(subject.groupId, toIndex).catch(report('move group', subject))
      return
    }
    const ownGroup = facts.groupOf(subject.tabId)
    const drop = tabDropAt(measured.items, insertionAt(measured.items, x), facts, {
      tabId: subject.tabId,
      ownGroup,
    })
    bridge.tabs
      .move(subject.tabId, drop.toIndex, drop.groupId)
      .catch(report('move', { ...subject, ...drop }))
  }

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const current = press.current
    if (current?.pointerId !== event.pointerId) return
    endPress()
    if (current.drag === null) return
    const { subject } = current
    const onBar =
      current.detached && subject.kind === 'tab' ? barTargetAt(event.clientX, event.clientY) : null
    const dropDetached = () =>
      bridge.tabs
        .dragDrop()
        .catch(report('drop', current.subject))
        .finally(() => {
          setRemoteMarker(null)
        })
    if (onBar !== null && subject.kind === 'tab') {
      // Over this window's bookmarks bar, unless another window is in front of it (main
      // knows the window order): the tab is bookmarked there and stays put (D-075).
      bridge.tabs
        .dragIsOverOwnWindow()
        .then(async (own) => {
          if (!own) return dropDetached()
          await bridge.tabs.dragCancel()
          setRemoteMarker(null)
          dropOnBar({ kind: 'tab', tabId: subject.tabId }, onBar, useBookmarksBar.getState().rootId)
        })
        .catch((error: unknown) => {
          report('drop on the bookmarks bar', subject)(error)
          // The drag must not outlive the release.
          bridge.tabs.dragCancel().catch(report('cancel drag', subject))
          setRemoteMarker(null)
        })
      return
    }
    if (current.detached) {
      void dropDetached()
      return
    }
    dropAlongStrip(current, event.clientX)
  }

  const handleTabKeyDown = (tab: TabState, event: KeyboardEvent<HTMLDivElement>) => {
    const index = visibleOrder.indexOf(tab.id)
    let target: TabId | undefined
    switch (event.key) {
      case 'ArrowLeft':
        target = visibleOrder[index - 1]
        break
      case 'ArrowRight':
        target = visibleOrder[index + 1]
        break
      case 'Home':
        target = visibleOrder[0]
        break
      case 'End':
        target = visibleOrder[visibleOrder.length - 1]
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
    elements.current.get(`tab:${String(target)}`)?.focus()
  }

  const dragged = drag === null ? new Set<string>() : draggedKeys(drag.subject)
  const offsetOf = (key: string) => (drag !== null && dragged.has(key) ? drag.offset : null)
  const marker = drag?.marker ?? remoteMarker
  const register = (key: string) => (element: HTMLElement | null) => {
    if (element === null) {
      elements.current.delete(key)
      return
    }
    elements.current.set(key, element)
    // What the layout report reads (`reportLayout`), in DOM order.
    element.dataset.stripItem = key
  }
  const estimate =
    items.reduce(
      (sum, item) =>
        sum +
        (item.kind === 'group'
          ? CHIP_ESTIMATE
          : item.tab.isPinned
            ? PINNED_TAB_WIDTH
            : TAB_MAX_WIDTH),
      0,
    ) +
    Math.max(0, items.length - 1) * TAB_GAP

  return (
    <div ref={containerRef} className="relative flex h-full min-w-0 flex-1 items-center">
      <div
        ref={stripRef}
        role="tablist"
        aria-label="Tabs"
        aria-orientation="horizontal"
        data-testid="tab-strip"
        data-dragging={drag === null ? undefined : drag.detached ? 'detached' : 'strip'}
        className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
        style={{ flex: `0 1 ${String(estimate)}px` }}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={cancelDrag}
        onLostPointerCapture={(event) => {
          const current = press.current
          // A chip's press before it becomes a drag has no capture to lose.
          if (current?.pointerId === event.pointerId && current.drag !== null) cancelDrag()
        }}
      >
        {items.map((item) => {
          const key = itemKey(item)
          const faded = drag?.detached === true && dragged.has(key)
          if (item.kind === 'group') {
            return (
              <TabGroupChip
                key={key}
                group={item.group}
                size={item.size}
                editing={editingGroup === item.group.id}
                onEditDone={() => {
                  setEditingGroup(null)
                }}
                dragOffset={offsetOf(key)}
                faded={faded}
                elementRef={register(key)}
                onPointerDown={(event) => {
                  startPress({ kind: 'group', groupId: item.group.id }, event, false)
                }}
              />
            )
          }
          const { tab } = item
          return (
            <Tab
              key={key}
              tab={tab}
              group={item.group}
              isActive={tab.id === activeTabId}
              isWindowFocused={isWindowFocused}
              dragOffset={offsetOf(key)}
              faded={faded}
              elementRef={register(key)}
              onPointerDown={(event) => {
                if (event.button === 0 && press.current === null && tab.id !== activeTabId) {
                  activateTab(tab.id)
                }
                startPress({ kind: 'tab', tabId: tab.id }, event, true)
              }}
              onKeyDown={(event) => {
                handleTabKeyDown(tab, event)
              }}
            />
          )
        })}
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
      {marker !== null && (
        <span
          aria-hidden
          data-testid="tab-drop-marker"
          className="pointer-events-none absolute top-1/2 z-20 h-[22px] w-[2px] -translate-y-1/2 rounded-full bg-accent"
          style={{ left: marker }}
        />
      )}
    </div>
  )
}
