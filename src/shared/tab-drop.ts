/**
 * Where a dragged tab or group lands in a tab strip (D-064, D-065), from the items the strip
 * shows. Pure, so the browser UI (drags within its strip) and main (drags between windows)
 * place drops by the same rules.
 */

/** A tab or group chip as the strip draws it, in CSS px of its window. */
export interface DropItem {
  readonly kind: 'tab' | 'group'
  /** The tab id, or the group id of a chip. */
  readonly id: number
  readonly left: number
  readonly width: number
}

/** What a strip's owner knows about its tabs (main's manager, or the UI's snapshot). */
export interface StripFacts {
  /** Every tab, in strip order (hidden ones of collapsed groups included). */
  readonly order: readonly number[]
  groupOf(tabId: number): number | null
  isPinned(tabId: number): boolean
  isCollapsed(groupId: number): boolean
}

/** A drop: the index the tab gets (in the strip without it) and the group it joins. */
export interface TabDrop {
  readonly toIndex: number
  readonly groupId: number | null
}

/** The insertion point for pointer `x`: how many items have their centre left of it. */
export function insertionAt(items: readonly DropItem[], x: number): number {
  return items.filter((item) => item.left + item.width / 2 < x).length
}

/** Where to draw the insertion marker for insertion point `index` (its x, in CSS px). */
export function markerX(items: readonly DropItem[], index: number, stripLeft: number): number {
  const next = items[index]
  if (next !== undefined) return next.left - 1
  const last = items.at(-1)
  return last === undefined ? stripLeft : last.left + last.width + 1
}

/** The first tab of an item (a chip's first tab), or undefined. */
function firstTabOf(item: DropItem | undefined, facts: StripFacts): number | undefined {
  if (item === undefined) return undefined
  if (item.kind === 'tab') return item.id
  return facts.order.find((id) => facts.groupOf(id) === item.id)
}

/**
 * A tab dropped at insertion point `index` among `items` (which do not include it):
 * - it goes before the item after the drop (a chip: before its group's first tab), or last;
 * - it joins a group when dropped right after an expanded group's chip or between two of the
 *   group's tabs, and stays in its own group (`ownGroup`) at that group's end;
 * - pinning follows from its neighbours, which main decides (StripModel.move).
 */
export function tabDropAt(
  items: readonly DropItem[],
  index: number,
  facts: StripFacts,
  dragged: { readonly tabId: number; readonly ownGroup: number | null },
): TabDrop {
  const order = facts.order.filter((id) => id !== dragged.tabId)
  const before = firstTabOf(items[index], facts)
  const toIndex = before === undefined ? order.length : Math.max(0, order.indexOf(before))
  const left = items[index - 1]
  const right = items[index]
  const groupOfItem = (item: DropItem | undefined) =>
    item?.kind === 'tab' ? facts.groupOf(item.id) : null
  let groupId: number | null = null
  if (left?.kind === 'group') {
    groupId = facts.isCollapsed(left.id) ? null : left.id
  } else {
    const leftGroup = groupOfItem(left)
    if (
      leftGroup !== null &&
      (leftGroup === groupOfItem(right) || leftGroup === dragged.ownGroup)
    ) {
      groupId = leftGroup
    }
  }
  return { toIndex, groupId }
}

/**
 * A strip's items as blocks a whole group can be dropped between: each unpinned tab
 * outside a group, and each group (its chip and shown tabs) as one block. Pinned tabs and
 * the dragged group are left out.
 */
export function groupBlocks(
  items: readonly DropItem[],
  facts: StripFacts,
  draggedGroup: number,
): { readonly firstTab: number | undefined; readonly left: number; readonly width: number }[] {
  const blocks: {
    firstTab: number | undefined
    left: number
    width: number
    group: number | null
  }[] = []
  for (const item of items) {
    const group = item.kind === 'group' ? item.id : facts.groupOf(item.id)
    if (group === draggedGroup) continue
    if (item.kind === 'tab' && facts.isPinned(item.id)) continue
    const last = blocks.at(-1)
    if (group !== null && last?.group === group) {
      last.width = item.left + item.width - last.left
      continue
    }
    blocks.push({ firstTab: firstTabOf(item, facts), left: item.left, width: item.width, group })
  }
  return blocks.map(({ firstTab, left, width }) => ({ firstTab, left, width }))
}

/**
 * The index a whole group dropped at pointer `x` starts at, in the strip without its tabs:
 * before the block whose centre is right of `x`, never among pinned tabs or inside another
 * group.
 */
export function groupDropAt(
  items: readonly DropItem[],
  x: number,
  facts: StripFacts,
  groupId: number,
): number {
  const order = facts.order.filter((id) => facts.groupOf(id) !== groupId)
  const blocks = groupBlocks(items, facts, groupId)
  const next = blocks.find((block) => block.left + block.width / 2 >= x)
  const before = next?.firstTab
  if (before === undefined) return order.length
  return Math.max(0, order.indexOf(before))
}

/** Where to draw the insertion marker while a whole group is dragged to pointer `x`. */
export function groupMarkerX(
  items: readonly DropItem[],
  x: number,
  facts: StripFacts,
  groupId: number,
  stripLeft: number,
): number {
  const blocks = groupBlocks(items, facts, groupId)
  const next = blocks.find((block) => block.left + block.width / 2 >= x)
  if (next !== undefined) return next.left - 1
  const last = blocks.at(-1)
  return last === undefined ? stripLeft : last.left + last.width + 1
}
