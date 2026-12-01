import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent, KeyboardEvent, MouseEvent } from 'react'
import { ChevronsRight, Folder, Globe } from 'lucide-react'
import type { BookmarkBarItem, BookmarkDropSource, OpenDisposition } from '@shared/ipc/contract'
import { cx } from '../../ui/cx'
import { dragEndOf } from '../../ui/internal-drag'
import { bridge } from '../bridge'
import {
  currentInternalDrag,
  dropOnBar,
  endInternalDrag,
  isRegisteredBookmarkDrag,
  registerBarHitTest,
  registeredBookmarkToken,
  shownTabBarDrop,
  startInternalDrag,
  useBarNotice,
  useTabBarDrop,
} from '../state/bar-drop'
import { useBookmarksBar } from '../state/bookmarks-bar'
import {
  barDropAt,
  barKeyAction,
  droppedLinkText,
  droppedLinkTitle,
  droppedLinkUrl,
  isNoOpSlot,
  type BarDropTarget,
  type BarItemBox,
  type BarStop,
} from './bar-drop'

/** The bar's tab stop: an item by id, or "»"; `index` is where it was, for when it goes. */
interface RovingStop {
  readonly key: number | 'overflow' | null
  readonly index: number
}

/** Room kept for the "»" button when items overflow, in CSS px. */
const OVERFLOW_BUTTON_WIDTH = 32

function report(action: string, id?: number) {
  return (error: unknown) => {
    console.error(`[bookmarks] ${action} failed`, id === undefined ? {} : { id }, error)
  }
}

/** Where a native menu opens: below the element's left edge (browser UI CSS px). */
function anchorBelow(element: HTMLElement): { x: number; y: number } {
  const rect = element.getBoundingClientRect()
  return { x: Math.max(0, Math.round(rect.left)), y: Math.max(0, Math.round(rect.bottom)) }
}

/** Plain click: this tab; Cmd/Ctrl-click: background tab; Shift-click: new tab (Chrome). */
function dispositionOf(event: MouseEvent): OpenDisposition {
  if (bridge.platform === 'darwin' ? event.metaKey : event.ctrlKey) return 'background-tab'
  if (event.shiftKey) return 'new-tab'
  return 'current'
}

/** A link dropped from a web page or another app: untrusted, checked again by main. */
function droppedLink(data: DataTransfer): BookmarkDropSource | null {
  const url = droppedLinkUrl(data.getData('text/uri-list'))
  if (url === null) return null
  return { kind: 'link', url, title: droppedLinkTitle(droppedLinkText(data.getData('text/html'))) }
}

/**
 * Where a drop at client `x` lands among the first `fitting` items of the bar's `list`, with
 * the marker's x relative to the list (where it is drawn).
 */
function dropTargetAt(
  list: HTMLElement | null,
  fitting: number,
  x: number,
  draggedId: number | null,
): BarDropTarget {
  if (list === null) return { kind: 'slot', slot: 0, markerX: 0 }
  const origin = list.getBoundingClientRect().left
  const boxes: BarItemBox[] = Array.from(list.querySelectorAll<HTMLElement>('[data-bar-item]'))
    .slice(0, fitting)
    .map((element) => {
      const rect = element.getBoundingClientRect()
      return {
        id: Number(element.dataset.bookmarkId),
        kind: element.dataset.kind === 'folder' ? 'folder' : 'url',
        left: rect.left - origin,
        width: rect.width,
      }
    })
  return barDropAt(boxes, x - origin, 0, draggedId)
}

/**
 * The bookmarks bar (D-054): the bar root's items under the toolbar, shown when the
 * `bookmarksBar.visible` setting is on (Cmd/Ctrl+Shift+B). Bookmarks open through main by id;
 * folders and the items that do not fit ("»") open native menus, which can draw over the
 * page. The content area below shrinks, so the page view's bounds follow the bar.
 *
 * Drag and drop (D-075): items are reordered by dragging and go into a folder dropped on its
 * middle; the address bar's page icon, a tab dragged out of the strip and links dragged from
 * pages are bookmarked where they are dropped. A marker shows the drop; Esc cancels. Main
 * owns the tree: the bar only sends the intent.
 *
 * Keyboard (D-077): an ARIA toolbar with one tab stop. Left/Right/Home/End move between the
 * items, Enter or Space opens, Down opens a folder's menu, Shift+F10 or the context-menu key
 * the item's menu. Cmd+Option+Shift+B (macOS) or Alt+Shift+B focuses it.
 */
export function BookmarksBar() {
  const { visible, rootId, items, total } = useBookmarksBar()
  const toolbarRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [fitting, setFitting] = useState(items.length)
  /** `fitting` for event handlers that outlive a render (the strip's hit test). */
  const fittingRef = useRef(items.length)
  const [roving, setRoving] = useState<RovingStop>({ key: null, index: 0 })
  /**
   * The focus is (or just was) in the bar: true from a focus in it until it moves elsewhere.
   * A focused item that is deleted takes the focus with it; its neighbour gets it back.
   */
  const focusedWithin = useRef(false)
  /** The items as last drawn: where a deleted item was. */
  const previousItems = useRef(items)
  /** An HTML drag over the bar (an item, the page icon or a link). */
  const [drop, setDrop] = useState<BarDropTarget | null>(null)
  /** A tab dragged out of the strip (pointer events, D-065), over this window (D-086). */
  const tabDrop = useTabBarDrop(shownTabBarDrop)
  /** A drop main refused, said briefly. */
  const notice = useBarNotice((state) => state.text)

  // How many items fit before the "»" button (re-measured on resize and changes).
  useLayoutEffect(() => {
    const list = listRef.current
    if (!visible || list === null) return
    const measure = () => {
      const buttons = Array.from(list.querySelectorAll<HTMLElement>('[data-bar-item]'))
      const available = list.clientWidth
      const right = (index: number) => {
        const element = buttons[index]
        return element === undefined ? 0 : element.offsetLeft + element.offsetWidth
      }
      let count = buttons.length
      const allFit = right(buttons.length - 1) <= available && total <= items.length
      if (!allFit) {
        count = 0
        while (count < buttons.length && right(count) <= available - OVERFLOW_BUTTON_WIDTH) {
          count += 1
        }
      }
      fittingRef.current = count
      setFitting(count)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    return () => {
      observer.disconnect()
    }
  }, [visible, items, total])

  // Tabs dragged out of the strip ask the bar where they would land.
  useEffect(() => {
    if (!visible || rootId === 0) return
    return registerBarHitTest((x, y) => {
      const rect = toolbarRef.current?.getBoundingClientRect()
      if (rect === undefined) return null
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null
      return dropTargetAt(listRef.current, fittingRef.current, x, null)
    })
  }, [visible, rootId])

  // A drag that ends anywhere (dropped elsewhere, Esc) leaves no marker behind, and is
  // forgotten (after the bar's own drop handler, which runs first). Dropped in this UI, it
  // cannot be dropped anywhere else (D-084).
  useEffect(() => {
    const ended = (event: globalThis.DragEvent) => {
      setDrop(null)
      endInternalDrag(dragEndOf(event.dataTransfer))
    }
    const dropped = () => {
      setDrop(null)
      endInternalDrag({ settled: true })
    }
    window.addEventListener('dragend', ended)
    window.addEventListener('drop', dropped)
    return () => {
      window.removeEventListener('dragend', ended)
      window.removeEventListener('drop', dropped)
    }
  }, [])

  /** The bar's focus stops in order: the shown items, then "»". */
  const stops = (): HTMLElement[] =>
    Array.from(toolbarRef.current?.querySelectorAll<HTMLElement>('[data-bar-stop]') ?? [])

  const focusStop = (index: number) => {
    const all = stops()
    const at = Math.min(index, all.length - 1)
    all[at]?.focus()
  }

  // The focused item was deleted (or moved off the bar): its neighbour takes the focus.
  useLayoutEffect(() => {
    const before = previousItems.current
    previousItems.current = items
    const { key } = roving
    if (typeof key !== 'number' || items.some((item) => item.id === key)) return
    const active = document.activeElement
    if (!focusedWithin.current || (active !== null && active !== document.body)) return
    const was = before.findIndex((item) => item.id === key)
    const all = stops()
    all[Math.min(was === -1 ? roving.index : was, all.length - 1)]?.focus()
  }, [items, roving])

  // The focus-bookmarks-bar command: the bar's tab stop (the item that last had the focus).
  useEffect(
    () =>
      bridge.browser.onFocusBookmarksBar(() => {
        toolbarRef.current?.querySelector<HTMLElement>('[data-bar-stop][tabindex="0"]')?.focus()
      }),
    [],
  )

  if (!visible) return null

  const shown = Math.min(fitting, items.length)
  const overflow = fitting < total
  const stopCount = shown + (overflow ? 1 : 0)
  // The tab stop follows its item when items are added, moved or removed before it.
  const keyIndex =
    roving.key === 'overflow'
      ? overflow
        ? shown
        : -1
      : items.slice(0, shown).findIndex((item) => item.id === roving.key)
  const rovingIndex =
    keyIndex !== -1 ? keyIndex : Math.min(roving.index, Math.max(0, stopCount - 1))

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = stops()
    const element = event.target as HTMLElement
    const index = all.indexOf(element)
    if (index === -1) return
    const stop: BarStop =
      element.dataset.barStop === 'folder' || element.dataset.barStop === 'overflow'
        ? element.dataset.barStop
        : 'url'
    const action = barKeyAction(event, index, all.length, stop)
    if (action === null) return
    event.preventDefault()
    switch (action.kind) {
      case 'focus':
        focusStop(action.index)
        break
      case 'menu':
        // The folder's or "»"'s own click opens its native menu below it.
        element.click()
        break
      case 'context-menu': {
        const id = Number(element.dataset.bookmarkId)
        bridge.bookmarks
          .showContextMenu(id, anchorBelow(element))
          .catch(report('show bookmark menu', id))
        break
      }
    }
  }

  /** How the bar would take this drag, if at all (copy: a new bookmark). */
  const effectOf = (event: DragEvent): 'move' | 'copy' | null => {
    if (rootId === 0) return null
    const { types } = event.dataTransfer
    const internal = currentInternalDrag(types)
    if (internal !== null) return internal.kind === 'bookmark' ? 'move' : 'copy'
    // A bookmark from another window's bar or a bookmarks page moves here (D-084).
    if (isRegisteredBookmarkDrag(types)) return 'move'
    return types.includes('text/uri-list') ? 'copy' : null
  }
  const draggedId = (event: DragEvent) => {
    const internal = currentInternalDrag(event.dataTransfer.types)
    return internal?.kind === 'bookmark' ? internal.id : null
  }

  const marker = drop ?? tabDrop
  const targetAt = (x: number, draggedId: number | null) =>
    dropTargetAt(listRef.current, fitting, x, draggedId)

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="Bookmarks bar"
      data-testid="bookmarks-bar"
      data-drop={marker === null ? undefined : marker.kind}
      className="flex h-8 shrink-0 items-center gap-1 border-b border-border bg-surface-1 px-2"
      onKeyDown={onKeyDown}
      onFocus={() => {
        focusedWithin.current = true
      }}
      onBlur={(event) => {
        const next = event.relatedTarget
        if (next instanceof Node && toolbarRef.current?.contains(next) === true) return
        const left = event.target
        // A focused item removed from the page blurs too: then the focus is still "ours".
        queueMicrotask(() => {
          if (left.isConnected) focusedWithin.current = false
        })
      }}
      onDragOver={(event) => {
        const effect = effectOf(event)
        if (effect === null) return
        event.preventDefault()
        event.dataTransfer.dropEffect = effect
        setDrop(targetAt(event.clientX, draggedId(event)))
      }}
      onDragLeave={(event) => {
        const next = event.relatedTarget
        if (!(next instanceof Node) || toolbarRef.current?.contains(next) !== true) setDrop(null)
      }}
      onDrop={(event) => {
        setDrop(null)
        if (effectOf(event) === null) return
        event.preventDefault()
        const internal = currentInternalDrag(event.dataTransfer.types)
        // The token is drag data, readable only now (D-084).
        const registered = registeredBookmarkToken(event.dataTransfer)
        const target = targetAt(event.clientX, draggedId(event))
        // Dropped: the drag is over even if its source never hears `dragend`.
        endInternalDrag({ settled: true })
        let source: BookmarkDropSource | null
        if (internal?.kind === 'bookmark') {
          if (target.kind === 'slot' && isNoOpSlot(internal.fromIndex, target.slot)) return
          source = { kind: 'bookmark', id: internal.id }
        } else if (internal?.kind === 'tab') {
          source = { kind: 'tab', tabId: internal.tabId }
        } else if (registered !== null) {
          // Main knows which bookmark that drag started with; this window does not.
          source = { kind: 'registered', token: registered }
        } else if (isRegisteredBookmarkDrag(event.dataTransfer.types)) {
          // A bookmark drag without a usable token (forged): nothing to drop.
          source = null
        } else {
          source = droppedLink(event.dataTransfer)
        }
        if (source !== null) dropOnBar(source, target, rootId)
      }}
    >
      <div
        ref={listRef}
        className="relative flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden"
      >
        {items.map((item, index) => (
          <BarItem
            key={item.id}
            item={item}
            index={index}
            hidden={index >= fitting}
            tabbable={index === rovingIndex}
            dropInto={marker?.kind === 'into' && marker.folderId === item.id}
            onFocusStop={() => {
              setRoving({ key: item.id, index })
            }}
          />
        ))}
        {items.length === 0 && (
          <span className="truncate px-1 text-[12px] text-text-subtle">
            Bookmarks you add to the bookmarks bar appear here.
          </span>
        )}
        {marker?.kind === 'slot' && (
          <span
            aria-hidden
            data-testid="bookmarks-bar-drop-marker"
            className="pointer-events-none absolute top-1/2 z-10 h-[18px] w-[2px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent"
            style={{ left: Math.max(1, marker.markerX) }}
          />
        )}
      </div>
      {notice !== null && (
        <span
          role="alert"
          data-testid="bookmarks-bar-notice"
          className="shrink-0 truncate px-1 text-[12px] text-danger"
        >
          {notice}
        </span>
      )}
      {overflow && (
        <button
          type="button"
          aria-label="More bookmarks"
          aria-haspopup="menu"
          title="More bookmarks"
          data-testid="bookmarks-bar-overflow"
          data-bar-stop="overflow"
          tabIndex={rovingIndex === shown ? 0 : -1}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-3 hover:text-text focus-visible:-outline-offset-2"
          onFocus={() => {
            setRoving({ key: 'overflow', index: shown })
          }}
          onClick={(event) => {
            bridge.bookmarks
              .showOverflow(fitting, anchorBelow(event.currentTarget))
              .catch(report('show more bookmarks'))
          }}
        >
          <ChevronsRight size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

function BarItem({
  item,
  index,
  hidden,
  tabbable,
  dropInto,
  onFocusStop,
}: {
  readonly item: BookmarkBarItem
  readonly index: number
  readonly hidden: boolean
  /** The toolbar's one tab stop (roving tabindex). */
  readonly tabbable: boolean
  /** A drag would drop into this folder. */
  readonly dropInto: boolean
  readonly onFocusStop: () => void
}) {
  const isFolder = item.kind === 'folder'
  const label = item.title.trim() === '' ? item.url : item.title
  return (
    <button
      type="button"
      data-testid="bookmarks-bar-item"
      data-bookmark-id={item.id}
      data-kind={item.kind}
      data-bar-item=""
      data-bar-stop={hidden ? undefined : item.kind}
      data-drop-into={dropInto ? '' : undefined}
      aria-hidden={hidden ? true : undefined}
      aria-haspopup={isFolder ? 'menu' : undefined}
      tabIndex={!hidden && tabbable ? 0 : -1}
      draggable={!hidden}
      title={isFolder ? item.title : `${item.title}\n${item.url}`}
      className={cx(
        'flex h-6 max-w-[180px] shrink-0 items-center gap-1.5 rounded-md px-1.5',
        'text-[12px] text-text-muted transition-colors duration-100 hover:bg-surface-3 hover:text-text',
        'focus-visible:-outline-offset-2',
        dropInto && 'bg-surface-3 text-text ring-2 ring-accent/50',
        hidden && 'invisible',
      )}
      onFocus={onFocusStop}
      onMouseDown={(event) => {
        // Stops middle-button autoscroll from starting on the bar.
        if (event.button === 1) event.preventDefault()
      }}
      onDragStart={(event) => {
        startInternalDrag(
          { kind: 'bookmark', id: item.id, isFolder, fromIndex: index },
          event.dataTransfer,
        )
        event.dataTransfer.effectAllowed = 'copyMove'
        // Dropped on a page or another app, a bookmark is a link (as in Chrome).
        if (!isFolder) {
          event.dataTransfer.setData('text/uri-list', item.url)
          event.dataTransfer.setData('text/plain', item.url)
        }
      }}
      onDragEnd={(event) => {
        endInternalDrag(dragEndOf(event.dataTransfer))
      }}
      onClick={(event) => {
        if (isFolder) {
          bridge.bookmarks
            .showFolderMenu(item.id, anchorBelow(event.currentTarget))
            .catch(report('show folder', item.id))
          return
        }
        bridge.bookmarks.open(item.id, dispositionOf(event)).catch(report('open', item.id))
      }}
      onAuxClick={(event) => {
        if (event.button !== 1 || isFolder) return
        bridge.bookmarks.open(item.id, 'background-tab').catch(report('open', item.id))
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        bridge.bookmarks.showContextMenu(item.id).catch(report('show bookmark menu', item.id))
      }}
    >
      <BarItemIcon item={item} />
      {label !== '' && <span className="min-w-0 truncate">{label}</span>}
    </button>
  )
}

function BarItemIcon({ item }: { readonly item: BookmarkBarItem }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (item.kind === 'folder') {
    return <Folder size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
  }
  if (item.favicon?.startsWith('data:') === true && failed !== item.favicon) {
    const src = item.favicon
    return (
      <img
        src={src}
        width={14}
        height={14}
        alt=""
        draggable={false}
        className="size-3.5 shrink-0 object-contain"
        onError={() => {
          setFailed(src)
        }}
      />
    )
  }
  return (
    <Globe size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-text-subtle" />
  )
}
