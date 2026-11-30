import { useState, type DragEvent } from 'react'
import { Pencil, Plus } from 'lucide-react'
import type { Shortcut } from '@shared/ipc/contract'
import { MAX_SHORTCUTS, shortcutLabelOf } from '@shared/shortcuts'
import { cx } from '../../ui/cx'
import { dispositionOf, openLink } from '../open-link'
import { ShortcutIcon } from './ShortcutIcon'

const DRAG_TYPE = 'application/x-dainamo-shortcut'

interface ShortcutGridProps {
  readonly shortcuts: readonly Shortcut[]
  readonly onAdd: () => void
  readonly onEdit: (shortcut: Shortcut) => void
  readonly onMove: (id: number, toIndex: number) => void
}

const tileClass = cx(
  'flex h-[92px] w-[92px] flex-col items-center justify-center gap-2 rounded-xl border border-border',
  'bg-surface-2/85 px-2 text-text transition-colors duration-100',
  'hover:border-border-strong hover:bg-surface-3/90',
)

/**
 * The shortcut tiles: click to open in this tab, middle or Cmd/Ctrl+click for a background
 * tab. Drag a tile onto another to reorder; the edit dialog has a keyboard alternative.
 */
export function ShortcutGrid({ shortcuts, onAdd, onEdit, onMove }: ShortcutGridProps) {
  const [dragging, setDragging] = useState<number | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)

  const endDrag = () => {
    setDragging(null)
    setDropIndex(null)
  }

  // Only drags that started on this page count: a page in another window can drag data of
  // any type over this one, so the moved id comes from local state, never from the drag data.
  const dropOn = (index: number) => (event: DragEvent) => {
    const id = dragging
    endDrag()
    if (id === null) return
    event.preventDefault()
    onMove(id, index)
  }

  return (
    <ul
      aria-label="Shortcuts"
      data-testid="shortcuts"
      className="flex flex-wrap justify-center gap-3"
    >
      {shortcuts.map((shortcut, index) => {
        const label = shortcutLabelOf(shortcut)
        return (
          <li
            key={shortcut.id}
            data-testid="shortcut"
            data-shortcut-id={shortcut.id}
            className={cx(
              'group relative rounded-xl',
              dragging === shortcut.id && 'opacity-40',
              dropIndex === index && dragging !== shortcut.id && 'ring-2 ring-accent/70',
            )}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.setData(DRAG_TYPE, String(shortcut.id))
              event.dataTransfer.effectAllowed = 'move'
              setDragging(shortcut.id)
            }}
            onDragEnd={endDrag}
            onDragOver={(event) => {
              if (dragging === null || !event.dataTransfer.types.includes(DRAG_TYPE)) return
              event.preventDefault()
              event.dataTransfer.dropEffect = 'move'
              setDropIndex(index)
            }}
            onDragLeave={() => {
              setDropIndex((current) => (current === index ? null : current))
            }}
            onDrop={dropOn(index)}
          >
            <button
              type="button"
              data-testid="shortcut-link"
              title={shortcut.url}
              className={tileClass}
              onMouseDown={(event) => {
                if (event.button === 1) event.preventDefault()
              }}
              onClick={(event) => {
                openLink(shortcut.url, dispositionOf(event))
              }}
              onAuxClick={(event) => {
                if (event.button === 1) openLink(shortcut.url, dispositionOf(event))
              }}
            >
              {/* Keyed by URL: an edited address gets a fresh icon, not the old fallback. */}
              <ShortcutIcon key={shortcut.url} url={shortcut.url} />
              <span
                data-testid="shortcut-title"
                className="w-full truncate text-center text-[12px] font-medium"
              >
                {label}
              </span>
            </button>
            <button
              type="button"
              data-testid="shortcut-edit"
              aria-label={`Edit shortcut ${label}`}
              title="Edit shortcut"
              className={cx(
                'absolute top-1 right-1 flex size-6 items-center justify-center rounded-md text-text-muted',
                'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100',
                'hover:bg-surface-3 hover:text-text focus-visible:opacity-100',
              )}
              onClick={() => {
                onEdit(shortcut)
              }}
            >
              <Pencil size={12} strokeWidth={2} aria-hidden="true" />
            </button>
          </li>
        )
      })}
      {shortcuts.length < MAX_SHORTCUTS && (
        <li>
          <button type="button" data-testid="shortcut-add" className={tileClass} onClick={onAdd}>
            <span className="flex size-10 items-center justify-center rounded-lg text-text-muted">
              <Plus size={22} strokeWidth={1.75} aria-hidden="true" />
            </span>
            <span className="text-[12px] font-medium">Add site</span>
          </button>
        </li>
      )}
    </ul>
  )
}
