import { useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { ChevronsRight, Folder, Globe } from 'lucide-react'
import type { BookmarkBarItem, OpenDisposition } from '@shared/ipc/contract'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'
import { useBookmarksBar } from '../state/bookmarks-bar'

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

/**
 * The bookmarks bar (D-054): the bar root's items under the toolbar, shown when the
 * `bookmarksBar.visible` setting is on (Cmd/Ctrl+Shift+B). Bookmarks open through main by id;
 * folders and the items that do not fit ("»") open native menus, which can draw over the
 * page. The content area below shrinks, so the page view's bounds follow the bar.
 */
export function BookmarksBar() {
  const { visible, items, total } = useBookmarksBar()
  const listRef = useRef<HTMLDivElement>(null)
  const [fitting, setFitting] = useState(items.length)

  // How many items fit before the "»" button (re-measured on resize and changes).
  useLayoutEffect(() => {
    const list = listRef.current
    if (!visible || list === null) return
    const measure = () => {
      const buttons = Array.from(list.children) as HTMLElement[]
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
      setFitting(count)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    return () => {
      observer.disconnect()
    }
  }, [visible, items, total])

  if (!visible) return null

  const overflow = fitting < total

  return (
    <div
      role="toolbar"
      aria-label="Bookmarks bar"
      data-testid="bookmarks-bar"
      className="flex h-8 shrink-0 items-center gap-1 border-b border-border bg-surface-1 px-2"
    >
      <div
        ref={listRef}
        className="relative flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden"
      >
        {items.map((item, index) => (
          <BarItem key={item.id} item={item} hidden={index >= fitting} />
        ))}
        {items.length === 0 && (
          <span className="truncate px-1 text-[12px] text-text-subtle">
            Bookmarks you add to the bookmarks bar appear here.
          </span>
        )}
      </div>
      {overflow && (
        <button
          type="button"
          aria-label="More bookmarks"
          title="More bookmarks"
          data-testid="bookmarks-bar-overflow"
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-3 hover:text-text"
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

function BarItem({ item, hidden }: { readonly item: BookmarkBarItem; readonly hidden: boolean }) {
  const isFolder = item.kind === 'folder'
  const label = item.title.trim() === '' ? item.url : item.title
  return (
    <button
      type="button"
      data-testid="bookmarks-bar-item"
      data-bookmark-id={item.id}
      data-kind={item.kind}
      aria-hidden={hidden ? true : undefined}
      aria-haspopup={isFolder ? 'menu' : undefined}
      tabIndex={hidden ? -1 : 0}
      title={isFolder ? item.title : `${item.title}\n${item.url}`}
      className={cx(
        'flex h-6 max-w-[180px] shrink-0 items-center gap-1.5 rounded-md px-1.5',
        'text-[12px] text-text-muted transition-colors duration-100 hover:bg-surface-3 hover:text-text',
        hidden && 'invisible',
      )}
      onMouseDown={(event) => {
        // Stops middle-button autoscroll from starting on the bar.
        if (event.button === 1) event.preventDefault()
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
