import type { Point, Rectangle } from 'electron'
import type { TabDragSubject, TabDropOutcome, TabStripLayout } from '@shared/ipc/contract'
import {
  groupDropAt,
  groupMarkerX,
  insertionAt,
  markerX,
  tabDropAt,
  type DropItem,
  type StripFacts,
} from '@shared/tab-drop'
import type { Logger } from '../logging'
import type { MovedTab, MovedTabs, MovePlacement, TabManager } from '../tabs/tab-manager'

/**
 * Tab dragging between windows (docs/architecture.md, "Dragging tabs between windows";
 * D-065). Electron has no cross-window drag of its own, so:
 *
 * 1. Each browser UI reports where it draws its strip (`tabs:set-strip-layout`).
 * 2. When a tab (or a group's chip) is dragged out of its strip, the UI says so
 *    (`tabs:drag-detach`); from then on main follows the pointer itself, polling the cursor's
 *    screen position, because the pointer is over other windows.
 * 3. Main finds the browser window whose strip is under the pointer, and shows that window's
 *    UI where the drop would go (`tabs:drag-marker`).
 * 4. On release (`tabs:drag-drop`) main moves the tab without reloading it (D-048): into the
 *    strip under the pointer, or into a new window there. The window's last tab moves the
 *    window instead, as Chrome does. Esc or a lost pointer cancels (`tabs:drag-cancel`).
 */

/** A browser window as a drag sees it. */
export interface DragWindow {
  /** Its browser UI's webContents id (how IPC senders are known). */
  readonly uiId: number
  readonly kind: 'regular' | 'private'
  readonly manager: TabManager
  /** Its content area on screen (DIP). */
  contentBounds(): Rectangle
  /** Its whole frame on screen (DIP), for moving it. */
  bounds(): Rectangle
  /** Shows (x in CSS px) or hides (null) the drop marker in its strip. */
  showMarker(x: number | null): void
  /**
   * During this window's own drag: whether it is now the topmost window under the pointer
   * (its bookmarks bar shows a drop marker only then, D-086).
   */
  showOverOwnWindow(over: boolean): void
  /** Main ended the drag this window started (it failed or never ended): its UI resets. */
  dragEnded(): void
  setPosition(x: number, y: number): void
  focus(): void
  isMinimized(): boolean
}

export interface TabDragDeps {
  /** Every open browser window, most recently focused first (the topmost wins a tie). */
  readonly windows: () => readonly DragWindow[]
  /** The pointer's position on screen (DIP). */
  readonly cursor: () => Point
  /** Opens a window of `kind` adopting `moved`, at `bounds` (kept on a display). */
  readonly openWindow: (moved: MovedTabs, kind: DragWindow['kind'], bounds: Rectangle) => void
  readonly log: Logger
  readonly pollMs?: number
  /** A drag that never ends (a lost pointer release) is cancelled after this long. */
  readonly maxDurationMs?: number
}

export interface TabDragController {
  /** A strip's layout changed (or the window's UI reloaded). */
  setLayout(uiId: number, layout: TabStripLayout): void
  /** Starts following the pointer for a tab or group dragged out of `uiId`'s strip. */
  detach(uiId: number, subject: TabDragSubject): void
  /** Drops the drag `uiId` started where the pointer is now. */
  drop(uiId: number): TabDropOutcome
  cancel(uiId: number): void
  /**
   * Whether the pointer is over `uiId`'s own window now, not another window in front of it
   * (a tab released over its own bookmarks bar is bookmarked there, D-075).
   */
  isOverOwnWindow(uiId: number): boolean
  /**
   * A window closed, or its browser UI crashed: its layout goes (a reloaded UI reports it
   * again), and a drag from it ends.
   */
  windowClosed(uiId: number): void
  dispose(): void
}

/** Vertical slack around a strip that still counts as over it, in CSS px. */
const STRIP_SLOP_Y = 12
/** Room after the last tab (the new-tab button) that still drops at the end. */
const STRIP_SLOP_RIGHT = 48
/** Where a dropped window's frame goes relative to the pointer (it holds the tab). */
const NEW_WINDOW_GRAB = { x: 80, y: 18 } as const

/** Where a drop over `window` lands, from its reported layout. */
export interface DropTarget {
  readonly window: DragWindow
  /** The pointer's x in the window's CSS px. */
  readonly x: number
}

/**
 * The window whose strip is under `point`, among `windows` (first match wins). Windows
 * without a layout, minimized ones and `exclude` are skipped.
 */
export function stripUnder(
  windows: readonly DragWindow[],
  layouts: ReadonlyMap<number, TabStripLayout>,
  point: Point,
): DropTarget | null {
  for (const window of windows) {
    if (window.isMinimized()) continue
    const layout = layouts.get(window.uiId)
    if (layout === undefined) continue
    const content = window.contentBounds()
    const x = point.x - content.x
    const y = point.y - content.y
    if (x < 0 || y < 0 || x > content.width || y > content.height) {
      continue
    }
    const inStrip =
      x >= layout.left &&
      x <= layout.right + STRIP_SLOP_RIGHT &&
      y >= layout.top - STRIP_SLOP_Y &&
      y <= layout.bottom + STRIP_SLOP_Y
    // The pointer is over this window: it is the target or nothing (windows behind it are
    // hidden by it).
    return inStrip ? { window, x } : null
  }
  return null
}

/** The topmost window under `point` (its content area), among `windows`; minimized ones skipped. */
export function windowUnder(windows: readonly DragWindow[], point: Point): DragWindow | null {
  for (const window of windows) {
    if (window.isMinimized()) continue
    const content = window.contentBounds()
    const x = point.x - content.x
    const y = point.y - content.y
    if (x >= 0 && y >= 0 && x <= content.width && y <= content.height) return window
  }
  return null
}

/** The facts a drop rule needs, from a window's tab manager. */
export function stripFactsOf(manager: TabManager): StripFacts {
  return {
    order: manager.tabIds,
    groupOf: (id) => manager.groupOf(id),
    isPinned: (id) => manager.isPinned(id),
    isCollapsed: (id) => manager.group(id)?.collapsed === true,
  }
}

/** The layout's items without the dragged ones (the source strip still draws them). */
function itemsWithout(
  layout: TabStripLayout,
  subject: TabDragSubject,
  manager: TabManager,
): DropItem[] {
  return layout.items.filter((item) => {
    if (subject.kind === 'tab') return !(item.kind === 'tab' && item.id === subject.tabId)
    if (item.kind === 'group') return item.id !== subject.groupId
    return manager.groupOf(item.id) !== subject.groupId
  })
}

interface Session {
  readonly source: DragWindow
  readonly subject: TabDragSubject
  readonly startedAt: number
  timer: NodeJS.Timeout | undefined
  /** The window showing the marker, and where. */
  marked: { readonly uiId: number; readonly x: number } | null
  /** Whether the source window was last told it is under the pointer (null: not told yet). */
  overOwn: boolean | null
}

export function createTabDragController(deps: TabDragDeps): TabDragController {
  const layouts = new Map<number, TabStripLayout>()
  const pollMs = deps.pollMs ?? 16
  const maxDurationMs = deps.maxDurationMs ?? 120_000
  let session: Session | null = null

  const windowById = (uiId: number) => deps.windows().find((window) => window.uiId === uiId)

  /** Where the drag would drop now: a compatible window's strip, or null (a new window). */
  const target = (current: Session): DropTarget | null => {
    const found = stripUnder(deps.windows(), layouts, deps.cursor())
    // Private and regular windows never trade tabs (D-048): such a strip is no target.
    return found?.window.kind === current.source.kind ? found : null
  }

  /** The marker's x in `found`'s strip for the current drag. */
  const markerFor = (current: Session, found: DropTarget): number => {
    const layout = layouts.get(found.window.uiId)
    if (layout === undefined) return found.x
    const items = itemsWithout(layout, current.subject, found.window.manager)
    if (current.subject.kind === 'group') {
      const facts = stripFactsOf(found.window.manager)
      return groupMarkerX(items, found.x, facts, current.subject.groupId, layout.left)
    }
    return markerX(items, insertionAt(items, found.x), layout.left)
  }

  const setMarker = (current: Session, next: { uiId: number; x: number } | null) => {
    const previous = current.marked
    if (previous?.uiId === next?.uiId && previous?.x === next?.x) return
    if (previous !== null && previous.uiId !== next?.uiId)
      windowById(previous.uiId)?.showMarker(null)
    if (next !== null) windowById(next.uiId)?.showMarker(next.x)
    current.marked = next
  }

  const end = (current: Session) => {
    clearInterval(current.timer)
    current.timer = undefined
    setMarker(current, null)
    if (session === current) session = null
  }

  const poll = () => {
    const current = session
    if (current === null) return
    if (Date.now() - current.startedAt > maxDurationMs) {
      deps.log.warn('cancelled a tab drag that never ended')
      end(current)
      current.source.dragEnded()
      return
    }
    try {
      const found = target(current)
      setMarker(
        current,
        found === null ? null : { uiId: found.window.uiId, x: markerFor(current, found) },
      )
      const over = windowUnder(deps.windows(), deps.cursor())?.uiId === current.source.uiId
      if (current.overOwn !== over) {
        current.overOwn = over
        current.source.showOverOwnWindow(over)
      }
    } catch (error) {
      deps.log.error('tab drag update failed', { error })
      end(current)
      current.source.dragEnded()
    }
  }

  /** The tabs the drag carries, in strip order. */
  const subjectTabs = (current: Session): number[] =>
    current.subject.kind === 'tab'
      ? [current.subject.tabId]
      : current.source.manager.groupMembers(current.subject.groupId)

  const placementIn = (current: Session, found: DropTarget): MovePlacement | number => {
    const layout = layouts.get(found.window.uiId)
    const manager = found.window.manager
    const items = layout === undefined ? [] : itemsWithout(layout, current.subject, manager)
    const facts = stripFactsOf(manager)
    if (current.subject.kind === 'group') {
      return groupDropAt(items, found.x, facts, current.subject.groupId)
    }
    const { tabId } = current.subject
    const ownGroup = found.window.uiId === current.source.uiId ? manager.groupOf(tabId) : null
    const drop = tabDropAt(items, insertionAt(items, found.x), facts, { tabId, ownGroup })
    return { index: drop.toIndex, groupId: drop.groupId }
  }

  const release = (current: Session, allowLast: boolean): MovedTabs | undefined => {
    const { manager } = current.source
    if (current.subject.kind === 'group')
      return manager.releaseGroup(current.subject.groupId, allowLast)
    const moved: MovedTab | undefined = manager.release(current.subject.tabId, allowLast)
    return moved === undefined ? undefined : { tabs: [moved] }
  }

  const dropNow = (current: Session): TabDropOutcome => {
    const { source, subject } = current
    const tabs = subjectTabs(current)
    if (tabs.length === 0) return 'cancelled'
    const found = target(current)
    if (found !== null) {
      const placement = placementIn(current, found)
      if (found.window.uiId === source.uiId) {
        if (subject.kind === 'group') {
          source.manager.moveGroup(subject.groupId, typeof placement === 'number' ? placement : 0)
        } else if (typeof placement !== 'number') {
          source.manager.move(subject.tabId, placement.index, placement.groupId)
        }
        return 'moved'
      }
      const moved = release(current, true)
      if (moved === undefined) return 'cancelled'
      found.window.manager.adoptMoved(
        moved,
        typeof placement === 'number' ? { index: placement } : placement,
      )
      source.manager.closeIfEmpty()
      found.window.focus()
      return 'moved'
    }
    // Dropped away from any strip: the tabs get a window of their own there.
    const point = deps.cursor()
    const frame = source.bounds()
    const at = {
      x: Math.round(point.x - NEW_WINDOW_GRAB.x),
      y: Math.round(point.y - NEW_WINDOW_GRAB.y),
    }
    if (tabs.length >= source.manager.size) {
      // All of the window's tabs: the window itself moves, as in Chrome.
      source.setPosition(at.x, at.y)
      return 'window-moved'
    }
    const moved = release(current, false)
    if (moved === undefined) return 'cancelled'
    deps.openWindow(moved, source.kind, { ...at, width: frame.width, height: frame.height })
    return 'new-window'
  }

  return {
    setLayout(uiId, layout) {
      layouts.set(uiId, layout)
    },

    detach(uiId, subject) {
      const source = windowById(uiId)
      if (source === undefined) return
      const known =
        subject.kind === 'tab'
          ? source.manager.has(subject.tabId)
          : source.manager.group(subject.groupId) !== undefined
      // Only the sender's own tabs and groups (a stale snapshot asks for nothing).
      if (!known) return
      const previous = session
      if (previous !== null) {
        end(previous)
        // Another window's drag never ended (its release was lost): its UI resets.
        if (previous.source.uiId !== uiId) previous.source.dragEnded()
      }
      const started: Session = {
        source,
        subject,
        startedAt: Date.now(),
        timer: undefined,
        marked: null,
        overOwn: null,
      }
      session = started
      started.timer = setInterval(poll, pollMs)
      poll()
    },

    drop(uiId) {
      const current = session
      if (current?.source.uiId !== uiId) return 'cancelled'
      end(current)
      try {
        return dropNow(current)
      } catch (error) {
        deps.log.error('tab drop failed', { error })
        return 'cancelled'
      }
    },

    cancel(uiId) {
      if (session?.source.uiId === uiId) end(session)
    },

    isOverOwnWindow(uiId) {
      return windowUnder(deps.windows(), deps.cursor())?.uiId === uiId
    },

    windowClosed(uiId) {
      layouts.delete(uiId)
      const current = session
      if (current === null) return
      if (current.source.uiId === uiId) end(current)
      else if (current.marked?.uiId === uiId) current.marked = null
    },

    dispose() {
      if (session !== null) end(session)
      layouts.clear()
    },
  }
}
