import { useState } from 'react'
import type { KeyboardEvent, PointerEvent, Ref } from 'react'
import type { TabGroupState } from '@shared/ipc/contract'
import { MAX_TAB_GROUP_NAME_LENGTH, TAB_GROUP_COLOR_LABELS } from '@shared/tab-groups'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'

/** A group colour as a CSS value (a theme token, D-064). */
export function groupColorVar(color: TabGroupState['color']): string {
  return `var(--group-${color})`
}

function report(action: string, groupId: number) {
  return (error: unknown) => {
    console.error(`[tab-groups] ${action} failed`, { groupId }, error)
  }
}

interface TabGroupChipProps {
  readonly group: TabGroupState
  /** How many tabs the group has (shown while it is collapsed). */
  readonly size: number
  /** Its name is being edited (the chip menu's "Rename"). */
  readonly editing: boolean
  readonly onEditDone: () => void
  /** Horizontal offset while the group is being dragged, or null. */
  readonly dragOffset: number | null
  /** Drawn faint: the group is being dragged to another window. */
  readonly faded?: boolean
  readonly elementRef: Ref<HTMLElement>
  readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void
}

/**
 * A group's chip in the tab strip: its colour and name. Clicking it (or Enter / Space)
 * collapses or expands the group; dragging it moves the whole group; its menu renames,
 * recolours, ungroups, closes or moves the group (main, D-064).
 */
export function TabGroupChip({
  group,
  size,
  editing,
  onEditDone,
  dragOffset,
  faded = false,
  elementRef,
  onPointerDown,
}: TabGroupChipProps) {
  const color = groupColorVar(group.color)
  const label = group.name === '' ? `${TAB_GROUP_COLOR_LABELS[group.color]} group` : group.name
  const style = dragOffset === null ? undefined : { transform: `translateX(${dragOffset}px)` }
  if (editing) {
    return (
      <GroupNameEditor group={group} color={color} elementRef={elementRef} onDone={onEditDone} />
    )
  }
  return (
    <button
      ref={elementRef as Ref<HTMLButtonElement>}
      type="button"
      data-testid="tab-group-chip"
      data-group-id={group.id}
      data-color={group.color}
      data-collapsed={group.collapsed ? 'true' : 'false'}
      aria-expanded={!group.collapsed}
      aria-label={`${label}, ${String(size)} ${size === 1 ? 'tab' : 'tabs'}`}
      title={group.collapsed ? `${label} — expand` : `${label} — collapse`}
      className={cx(
        'app-no-drag relative flex h-[22px] max-w-[160px] shrink-0 items-center gap-1 rounded-md px-1.5',
        'text-[11px] font-semibold focus-visible:outline-offset-1',
        dragOffset !== null && 'z-10 bg-surface-0',
        faded && 'opacity-40',
      )}
      style={style}
      onPointerDown={onPointerDown}
      onClick={() => {
        bridge.tabGroups
          .update(group.id, { collapsed: !group.collapsed })
          .catch(report(group.collapsed ? 'expand' : 'collapse', group.id))
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        bridge.tabGroups.showContextMenu(group.id).catch(report('show menu', group.id))
      }}
    >
      {group.name === '' ? (
        <span aria-hidden className="size-2.5 rounded-full" style={{ backgroundColor: color }} />
      ) : (
        <span
          data-testid="tab-group-name"
          className="truncate rounded-[5px] px-1.5 leading-[18px]"
          style={{ backgroundColor: color, color: 'var(--group-contrast)' }}
        >
          {group.name}
        </span>
      )}
      {group.collapsed && (
        <span data-testid="tab-group-count" className="text-text-muted tabular-nums">
          {size}
        </span>
      )}
    </button>
  )
}

/** The chip's inline name editor: Enter or leaving it saves, Esc cancels. */
function GroupNameEditor({
  group,
  color,
  elementRef,
  onDone,
}: {
  readonly group: TabGroupState
  readonly color: string
  readonly elementRef: Ref<HTMLElement>
  readonly onDone: () => void
}) {
  const [name, setName] = useState(group.name)
  const [finished, setFinished] = useState(false)
  const finish = (save: boolean) => {
    if (finished) return
    setFinished(true)
    if (save && name !== group.name) {
      bridge.tabGroups.update(group.id, { name }).catch(report('rename', group.id))
    }
    onDone()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      finish(true)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      finish(false)
    }
  }
  return (
    <span
      ref={elementRef}
      className="app-no-drag flex h-[22px] shrink-0 items-center gap-1 rounded-md border px-1"
      style={{ borderColor: color }}
    >
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
      <input
        data-testid="tab-group-name-input"
        aria-label="Group name"
        placeholder="Name this group"
        autoFocus
        maxLength={MAX_TAB_GROUP_NAME_LENGTH}
        value={name}
        spellCheck={false}
        className="w-[120px] bg-transparent text-[11px] text-text outline-none placeholder:text-text-subtle"
        onChange={(event) => {
          setName(event.target.value)
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          finish(true)
        }}
      />
    </span>
  )
}
