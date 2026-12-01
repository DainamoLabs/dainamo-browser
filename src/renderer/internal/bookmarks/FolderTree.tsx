import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent, KeyboardEvent } from 'react'
import { ChevronRight, Folder } from 'lucide-react'
import { cx } from '../../ui/cx'
import { rowWindow, scrollToShow, treeKeyAction, type TreeRow } from './folder-tree'

/** Height of a tree row in CSS px (virtualization needs a fixed height). */
const ROW_HEIGHT = 30
/** Indentation per level, in CSS px (capped so deep trees stay readable). */
const INDENT = 14

export interface FolderTreeProps {
  readonly rows: readonly TreeRow[]
  readonly selected: number
  readonly onSelect: (id: number) => void
  readonly onToggle: (id: number, expand: boolean) => void
  readonly onLoadMore: (parentId: number) => void
  /** Whether a drag over the tree is a bookmark it takes (none without it). */
  readonly isOurDrag?: (event: DragEvent) => boolean
  readonly onDropInto?: (event: DragEvent, folderId: number) => void
  /**
   * `sidebar`: the page's tree beside the folder's contents. `picker`: a boxed tree of fixed
   * height that picks a folder ("Move to…").
   */
  readonly variant?: 'sidebar' | 'picker'
  /** The tree's `data-testid`; its rows' test ids start with it. */
  readonly testId?: string
  /** A folder shown but not selectable (the folder being moved: never into itself). */
  readonly disabledId?: number | undefined
  /** Focuses the tree's tab stop (the selected folder) once it is drawn. */
  readonly autoFocus?: boolean
}

/**
 * The bookmarks page's folder tree (D-076): an ARIA tree whose branches load when they are
 * expanded, a page of 500 subfolders at a time ("Show more folders"), and only the rows in
 * view are drawn, so tens of thousands of folders stay quick. One row is in the tab order
 * (roving focus); the keys are those of `treeKeyAction`. Bookmarks dragged from the list drop
 * into a folder here.
 */
export function FolderTree({
  rows,
  selected,
  onSelect,
  onToggle,
  onLoadMore,
  isOurDrag,
  onDropInto,
  variant = 'sidebar',
  testId = 'bookmark-folder-tree',
  disabledId,
  autoFocus = false,
}: FolderTreeProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(600)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<number | null>(null)
  /** A row to focus once it is drawn (after a key moved the focus). */
  const pendingFocus = useRef<string | null>(null)
  /** `autoFocus`: the tab stop is focused once the first rows are drawn. */
  const autoFocusPending = useRef(autoFocus)

  useEffect(() => {
    const element = scrollRef.current
    if (element === null) return
    const measure = () => {
      setViewport(element.clientHeight)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [])

  useLayoutEffect(() => {
    const key = pendingFocus.current
    if (key === null) return
    const element = scrollRef.current?.querySelector<HTMLElement>(
      `[data-row-key="${CSS.escape(key)}"]`,
    )
    if (element === null || element === undefined) return
    pendingFocus.current = null
    element.focus({ preventScroll: true })
  })

  const selectedKey = `folder:${String(selected)}`
  const keyIndex = (key: string | null) =>
    key === null ? -1 : rows.findIndex((row) => row.key === key)
  // The tab stop: the focused row if it is still there, else the selected folder, else the first.
  const tabIndexRow =
    keyIndex(focusKey) !== -1 ? keyIndex(focusKey) : Math.max(0, keyIndex(selectedKey))

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!autoFocusPending.current || element === null || rows.length === 0) return
    const row = element.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')
    if (row === null) return
    autoFocusPending.current = false
    const top = scrollToShow(tabIndexRow, element.scrollTop, element.clientHeight, ROW_HEIGHT)
    if (top !== element.scrollTop) {
      element.scrollTop = top
      setScrollTop(top)
    }
    row.focus({ preventScroll: true })
  }, [rows.length, tabIndexRow])

  const isDisabled = (id: number) => id === disabledId
  const select = (id: number) => {
    if (!isDisabled(id)) onSelect(id)
  }

  const moveFocus = (index: number) => {
    const row = rows[index]
    const element = scrollRef.current
    if (row === undefined || element === null) return
    setFocusKey(row.key)
    pendingFocus.current = row.key
    const top = scrollToShow(index, element.scrollTop, element.clientHeight, ROW_HEIGHT)
    if (top !== element.scrollTop) {
      element.scrollTop = top
      setScrollTop(top)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const key = (event.target as HTMLElement).dataset.rowKey
    const index = keyIndex(key ?? null)
    if (index === -1) return
    const action = treeKeyAction(event, rows, index)
    if (action === null) return
    event.preventDefault()
    switch (action.kind) {
      case 'focus':
        moveFocus(action.index)
        break
      case 'expand':
        onToggle(action.id, true)
        break
      case 'collapse':
        onToggle(action.id, false)
        break
      case 'select':
        select(action.id)
        break
      case 'load-more':
        onLoadMore(action.parentId)
        break
    }
  }

  const { start, end } = rowWindow(scrollTop, viewport, rows.length, ROW_HEIGHT)
  // The focused row stays drawn even when scrolled away, so the focus is never lost.
  const drawn = new Set<number>()
  for (let index = start; index < end; index += 1) drawn.add(index)
  if (tabIndexRow < rows.length) drawn.add(tabIndexRow)

  const picker = variant === 'picker'
  const Frame = picker ? 'div' : 'nav'
  return (
    <Frame
      aria-label={picker ? undefined : 'Bookmark folders'}
      className={
        picker
          ? 'mt-1.5 rounded-md border border-border bg-surface-1 p-1'
          : 'sticky top-[4.5rem] w-56 shrink-0 self-start'
      }
    >
      <div
        ref={scrollRef}
        data-testid={`${testId}-scroll`}
        className={cx('overflow-y-auto', picker ? 'h-72' : 'max-h-[calc(100vh-6rem)]')}
        onScroll={(event) => {
          setScrollTop(event.currentTarget.scrollTop)
        }}
      >
        <div
          role="tree"
          aria-label="Bookmark folders"
          data-testid={testId}
          data-rows={rows.length}
          className="relative"
          style={{ height: rows.length * ROW_HEIGHT }}
          onKeyDown={onKeyDown}
        >
          {[...drawn]
            .sort((a, b) => a - b)
            .map((index) => {
              const row = rows[index]
              if (row === undefined) return null
              return (
                <TreeItem
                  key={row.key}
                  row={row}
                  testId={testId}
                  disabled={row.kind === 'folder' && isDisabled(row.folder.id)}
                  top={index * ROW_HEIGHT}
                  selected={row.kind === 'folder' && row.folder.id === selected}
                  tabbable={index === tabIndexRow}
                  dropTarget={row.kind === 'folder' && row.folder.id === dropTarget}
                  onFocus={() => {
                    setFocusKey(row.key)
                  }}
                  onActivate={() => {
                    if (row.kind === 'folder') select(row.folder.id)
                    else if (row.kind === 'more') onLoadMore(row.parentId)
                  }}
                  onToggle={() => {
                    if (row.kind === 'folder' && row.expanded !== null) {
                      onToggle(row.folder.id, !row.expanded)
                    }
                  }}
                  onDragOver={(event) => {
                    if (row.kind !== 'folder' || isOurDrag?.(event) !== true) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = 'move'
                    setDropTarget(row.folder.id)
                  }}
                  onDragLeave={() => {
                    setDropTarget(null)
                  }}
                  onDrop={(event) => {
                    setDropTarget(null)
                    if (row.kind !== 'folder' || isOurDrag?.(event) !== true) return
                    event.preventDefault()
                    onDropInto?.(event, row.folder.id)
                  }}
                />
              )
            })}
        </div>
      </div>
    </Frame>
  )
}

function TreeItem({
  row,
  testId,
  disabled,
  top,
  selected,
  tabbable,
  dropTarget,
  onFocus,
  onActivate,
  onToggle,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  readonly row: TreeRow
  readonly testId: string
  readonly disabled: boolean
  readonly top: number
  readonly selected: boolean
  readonly tabbable: boolean
  readonly dropTarget: boolean
  readonly onFocus: () => void
  readonly onActivate: () => void
  readonly onToggle: () => void
  readonly onDragOver: (event: DragEvent) => void
  readonly onDragLeave: () => void
  readonly onDrop: (event: DragEvent) => void
}) {
  const padding = 4 + Math.min(row.level - 1, 12) * INDENT
  const common = {
    'data-row-key': row.key,
    'aria-level': row.level,
    tabIndex: tabbable ? 0 : -1,
    onFocus,
    style: { top, height: ROW_HEIGHT, paddingLeft: padding },
  }
  const base =
    'absolute right-0 left-0 flex min-w-0 items-center gap-1.5 rounded-md pr-2 text-left text-[13px] focus-visible:-outline-offset-2'

  if (row.kind === 'loading') {
    return (
      <div
        {...common}
        role="treeitem"
        aria-disabled
        aria-selected={false}
        className={cx(base, 'text-text-subtle')}
      >
        <span className="size-4 shrink-0" aria-hidden />
        Loading…
      </div>
    )
  }
  if (row.kind === 'more') {
    return (
      <div
        {...common}
        role="treeitem"
        aria-selected={false}
        data-testid={`${testId}-more`}
        className={cx(base, 'cursor-default text-text-muted hover:bg-surface-2 hover:text-text')}
        onClick={onActivate}
      >
        <span className="size-4 shrink-0" aria-hidden />
        <span className="truncate">
          Show {Math.min(row.remaining, 500).toLocaleString('en-US')} more folders
        </span>
      </div>
    )
  }
  const { folder, expanded } = row
  return (
    <div
      {...common}
      role="treeitem"
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      aria-expanded={expanded ?? undefined}
      aria-setsize={row.setsize}
      aria-posinset={row.posinset}
      data-testid={`${testId}-item`}
      data-folder-id={folder.id}
      title={disabled ? `${folder.title} (a folder cannot go inside itself)` : folder.title}
      className={cx(
        base,
        'cursor-default',
        disabled
          ? 'text-text-subtle'
          : selected
            ? 'bg-surface-3 text-text'
            : 'text-text-muted hover:bg-surface-2 hover:text-text',
        dropTarget && 'ring-2 ring-accent/50',
      )}
      onClick={onActivate}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <span
        aria-hidden
        data-testid={expanded === null ? undefined : `${testId}-toggle`}
        className="flex size-4 shrink-0 items-center justify-center text-text-subtle"
        onClick={(event) => {
          if (expanded === null) return
          // The chevron opens or closes the branch without showing the folder.
          event.stopPropagation()
          onToggle()
        }}
      >
        {expanded !== null && (
          <ChevronRight size={12} strokeWidth={2} className={cx(expanded && 'rotate-90')} />
        )}
      </span>
      <Folder size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
      <span className="truncate">{folder.title}</span>
    </div>
  )
}
