import { cleanTabGroupName, nextTabGroupColor, type TabGroupColor } from '@shared/tab-groups'

/** Tab and group ids are opaque numbers here (TabId, TabGroupId). */
type Id = number

/** A group's visible state. */
export interface TabGroupVisual {
  readonly name: string
  readonly color: TabGroupColor
  readonly collapsed: boolean
}

export interface TabGroupInfo extends TabGroupVisual {
  readonly id: Id
}

/** Where a tab goes when it joins the strip. */
export interface StripPlacement {
  /** The tab's index in the strip (clamped; pinned tabs first, groups kept together). */
  readonly index: number
  readonly pinned?: boolean
  /**
   * The group the tab joins: an id, null for none, or undefined to join a group only when
   * `index` lands strictly inside its run (as Chrome does for a new tab between two of its
   * tabs).
   */
  readonly groupId?: Id | null
}

/**
 * One window's tab strip, without Electron (docs/architecture.md, "Tab groups"; D-064): the
 * tab order, the pinned tabs and the groups. Every change goes through `commit`, which
 * restores the invariants whatever an operation asked for:
 *
 * - pinned tabs come first and are never grouped (D-055);
 * - a group's tabs are contiguous;
 * - a group without tabs does not exist.
 *
 * Operations on unknown ids are no-ops.
 */
export class StripModel {
  private order: readonly Id[] = []
  private readonly pinned = new Set<Id>()
  private readonly groupOfTab = new Map<Id, Id>()
  private readonly groups = new Map<Id, TabGroupInfo>()

  constructor(private readonly newGroupId: () => Id) {}

  /** The tabs in strip order. */
  get tabs(): readonly Id[] {
    return this.order
  }

  get size(): number {
    return this.order.length
  }

  get pinnedCount(): number {
    return this.pinned.size
  }

  has(id: Id): boolean {
    return this.order.includes(id)
  }

  indexOf(id: Id): number {
    return this.order.indexOf(id)
  }

  isPinned(id: Id): boolean {
    return this.pinned.has(id)
  }

  groupOf(id: Id): Id | null {
    return this.groupOfTab.get(id) ?? null
  }

  group(groupId: Id): TabGroupInfo | undefined {
    return this.groups.get(groupId)
  }

  /** The groups in strip order (by their first tab). */
  groupList(): TabGroupInfo[] {
    const seen = new Set<Id>()
    const list: TabGroupInfo[] = []
    for (const id of this.order) {
      const groupId = this.groupOfTab.get(id)
      if (groupId === undefined || seen.has(groupId)) continue
      seen.add(groupId)
      const group = this.groups.get(groupId)
      if (group !== undefined) list.push(group)
    }
    return list
  }

  /** A group's tabs in strip order. */
  members(groupId: Id): Id[] {
    return this.order.filter((id) => this.groupOfTab.get(id) === groupId)
  }

  /** Whether the tab is hidden in a collapsed group. */
  isHidden(id: Id): boolean {
    const groupId = this.groupOfTab.get(id)
    return groupId !== undefined && this.groups.get(groupId)?.collapsed === true
  }

  /**
   * Whether a tab dropped at `index` (of this strip, which does not have it) is pinned, by
   * the same rule as `move` (pin by drag, D-064): a drop from another window lands where
   * its marker showed. `current` is its state where it comes from.
   */
  pinnedAt(index: number, current: boolean): boolean {
    return this.pinnedBetween(this.order[index - 1], this.order[index], current)
  }

  /**
   * Pin by drag: before a pinned tab is pinned, after an unpinned one is unpinned, at the
   * boundary (or alone) keeps `current`.
   */
  private pinnedBetween(left: Id | undefined, right: Id | undefined, current: boolean): boolean {
    if (right !== undefined && this.pinned.has(right)) return true
    if (left !== undefined && !this.pinned.has(left)) return false
    return current
  }

  /** Adds a tab (unknown so far) at `placement`. */
  insert(id: Id, placement: StripPlacement): void {
    if (this.has(id)) return
    const pinned = placement.pinned === true
    if (pinned) this.pinned.add(id)
    const index = this.clampIndex(placement.index, pinned)
    let groupId = placement.groupId
    if (groupId === undefined) {
      const left = this.order[index - 1]
      const right = this.order[index]
      const leftGroup = left === undefined ? null : this.groupOf(left)
      groupId =
        leftGroup !== null && right !== undefined && this.groupOf(right) === leftGroup
          ? leftGroup
          : null
    }
    this.order = insertAt(this.order, id, index)
    if (!pinned && groupId !== null && this.groups.has(groupId)) {
      this.order = moveTo(this.order, id, this.indexInRun(groupId, id))
      this.groupOfTab.set(id, groupId)
    } else {
      this.order = moveTo(this.order, id, this.outsideRuns(id, this.order.indexOf(id)))
    }
    this.commit()
  }

  /** Removes a tab; its group goes with its last tab. */
  remove(id: Id): void {
    if (!this.has(id)) return
    this.order = this.order.filter((other) => other !== id)
    this.pinned.delete(id)
    this.groupOfTab.delete(id)
    this.commit()
  }

  /**
   * Moves a tab to `toIndex` (its index after the move), as the strip's drag asks:
   * - dropped before a pinned tab it is pinned; dropped after an unpinned one it is not;
   *   between the two runs it keeps its state (pin by drag, D-064);
   * - `groupId` is the group the strip shows it in; when undefined, it joins a group whose
   *   tabs are on both sides, stays in its own group at that group's edge, and else leaves.
   */
  move(id: Id, toIndex: number, groupId?: Id | null): void {
    if (!this.has(id)) return
    const next = moveTo(this.order, id, toIndex)
    const index = next.indexOf(id)
    const left = next[index - 1]
    const right = next[index + 1]
    const pinned = this.pinnedBetween(left, right, this.isPinned(id))

    let group: Id | null = null
    if (!pinned) {
      if (groupId !== undefined) {
        group = groupId !== null && this.groups.has(groupId) ? groupId : null
      } else {
        const leftGroup = left === undefined ? null : this.groupOf(left)
        const rightGroup = right === undefined ? null : this.groupOf(right)
        const own = this.groupOf(id)
        if (leftGroup !== null && leftGroup === rightGroup) group = leftGroup
        else if (own !== null && (leftGroup === own || rightGroup === own)) group = own
      }
    }

    this.order = next
    if (pinned) this.pinned.add(id)
    else this.pinned.delete(id)
    this.groupOfTab.delete(id)
    if (group !== null) {
      this.order = moveTo(this.order, id, this.indexInRun(group, id))
      this.groupOfTab.set(id, group)
    } else {
      // Not in a group: never left inside another group's run.
      this.order = moveTo(this.order, id, this.outsideRuns(id, this.order.indexOf(id)))
    }
    this.commit()
  }

  /**
   * Pins or unpins a tab: a pinned tab goes to the end of the pinned tabs and leaves its
   * group, an unpinned one to the start of the others (D-055).
   */
  setPinned(id: Id, pinned: boolean): void {
    if (!this.has(id) || this.pinned.has(id) === pinned) return
    const pinnedBefore = this.pinned.size
    if (pinned) {
      this.pinned.add(id)
      this.groupOfTab.delete(id)
    } else {
      this.pinned.delete(id)
    }
    this.order = moveTo(this.order, id, pinned ? pinnedBefore : this.pinned.size)
    if (!pinned) this.order = moveTo(this.order, id, this.outsideRuns(id, this.pinned.size))
    this.commit()
  }

  /**
   * Makes a new group of `ids` (pinned tabs are unpinned first, as in Chrome), placed where
   * the first of them is, keeping their order. Returns its id, or null if no tab qualifies.
   */
  createGroup(ids: readonly Id[], visual: Partial<TabGroupVisual> = {}): Id | null {
    const wanted = new Set(ids.filter((id) => this.has(id)))
    if (wanted.size === 0) return null
    for (const id of wanted) {
      if (this.pinned.delete(id)) this.order = moveTo(this.order, id, this.pinned.size)
    }
    const members = this.order.filter((id) => wanted.has(id))
    const first = members[0]
    if (first === undefined) return null
    const groupId = this.newGroupId()
    this.groups.set(groupId, {
      id: groupId,
      name: cleanTabGroupName(visual.name ?? ''),
      color: visual.color ?? nextTabGroupColor(this.groupList().map((group) => group.color)),
      collapsed: visual.collapsed === true,
    })
    const rest = this.order.filter((id) => !wanted.has(id))
    // Where the first member was, outside any other group's run.
    let at = rest.indexOf(this.nextNotIn(first, wanted) ?? -1)
    if (at === -1) at = rest.length
    at = this.outsideRunsIn(rest, Math.max(at, this.pinned.size))
    this.order = [...rest.slice(0, at), ...members, ...rest.slice(at)]
    for (const id of members) this.groupOfTab.set(id, groupId)
    this.commit()
    return groupId
  }

  /** Adds a tab to the end of a group (unpinning it first). */
  addToGroup(id: Id, groupId: Id): void {
    if (!this.has(id) || !this.groups.has(groupId) || this.groupOf(id) === groupId) return
    this.pinned.delete(id)
    this.groupOfTab.delete(id)
    const others = this.members(groupId)
    const last = others.at(-1)
    const rest = this.order.filter((other) => other !== id)
    const at = last === undefined ? rest.length : rest.indexOf(last) + 1
    this.order = insertAt(rest, id, at)
    this.groupOfTab.set(id, groupId)
    this.commit()
  }

  /** Takes a tab out of its group, placing it just after the group (as Chrome does). */
  removeFromGroup(id: Id): void {
    const groupId = this.groupOf(id)
    if (groupId === null) return
    const others = this.members(groupId).filter((other) => other !== id)
    this.groupOfTab.delete(id)
    const last = others.at(-1)
    if (last !== undefined) {
      const rest = this.order.filter((other) => other !== id)
      this.order = insertAt(rest, id, rest.indexOf(last) + 1)
    }
    this.commit()
  }

  /** Dissolves a group; its tabs stay where they are. */
  ungroup(groupId: Id): void {
    if (!this.groups.has(groupId)) return
    for (const id of this.members(groupId)) this.groupOfTab.delete(id)
    this.commit()
  }

  /**
   * Moves a whole group so that it starts at `toIndex` of the strip without its tabs,
   * after the pinned tabs and never inside another group (snapped to that group's nearer
   * edge).
   */
  moveGroup(groupId: Id, toIndex: number): void {
    const members = this.members(groupId)
    if (members.length === 0) return
    const inGroup = new Set(members)
    const rest = this.order.filter((id) => !inGroup.has(id))
    const at = this.outsideRunsIn(rest, clamp(toIndex, this.pinned.size, rest.length))
    this.order = [...rest.slice(0, at), ...members, ...rest.slice(at)]
    this.commit()
  }

  updateGroup(groupId: Id, changes: Partial<TabGroupVisual>): void {
    const group = this.groups.get(groupId)
    if (group === undefined) return
    this.groups.set(groupId, {
      ...group,
      ...(changes.name !== undefined && { name: cleanTabGroupName(changes.name) }),
      ...(changes.color !== undefined && { color: changes.color }),
      ...(changes.collapsed !== undefined && { collapsed: changes.collapsed }),
    })
  }

  clear(): void {
    this.order = []
    this.pinned.clear()
    this.groupOfTab.clear()
    this.groups.clear()
  }

  /** `index` clamped to the run a tab of that kind may take (pinned or not). */
  private clampIndex(index: number, pinned: boolean): number {
    const pinnedCount = this.order.filter((id) => this.pinned.has(id)).length
    return pinned ? clamp(index, 0, pinnedCount) : clamp(index, pinnedCount, this.order.length)
  }

  /**
   * Where `id` (in the strip) goes to be within `groupId`'s run: the insertion point among
   * the other tabs nearest to where it is now.
   */
  private indexInRun(groupId: Id, id: Id): number {
    const without = this.order.filter((other) => other !== id)
    const position = this.order.indexOf(id)
    const start = without.findIndex((other) => this.groupOfTab.get(other) === groupId)
    if (start === -1) return position
    let end = start
    while (end < without.length && this.groupOfTab.get(without[end] ?? -1) === groupId) end += 1
    return clamp(position, start, end)
  }

  /** For a tab not in a group: `index` moved out of any group's run it falls inside. */
  private outsideRuns(id: Id, index: number): number {
    const rest = this.order.filter((other) => other !== id)
    return this.outsideRunsIn(rest, clamp(index, 0, rest.length))
  }

  /**
   * `index` (an insertion point in `order`) moved to the nearer edge of the group run it
   * falls strictly inside, if any.
   */
  private outsideRunsIn(order: readonly Id[], index: number): number {
    const left = order[index - 1]
    const right = order[index]
    if (left === undefined || right === undefined) return index
    const groupId = this.groupOfTab.get(left)
    if (groupId === undefined || this.groupOfTab.get(right) !== groupId) return index
    let start = index
    while (start > 0 && this.groupOfTab.get(order[start - 1] ?? -1) === groupId) start -= 1
    let end = index
    while (end < order.length && this.groupOfTab.get(order[end] ?? -1) === groupId) end += 1
    return index - start <= end - index ? start : end
  }

  /** The first tab after `id` in strip order that is not in `excluded`. */
  private nextNotIn(id: Id, excluded: ReadonlySet<Id>): Id | undefined {
    const index = this.order.indexOf(id)
    return this.order.slice(index + 1).find((other) => !excluded.has(other))
  }

  /** Restores the invariants (see the class comment). */
  private commit(): void {
    for (const id of this.pinned) {
      if (!this.order.includes(id)) this.pinned.delete(id)
      this.groupOfTab.delete(id)
    }
    for (const id of [...this.groupOfTab.keys()]) {
      if (!this.order.includes(id)) this.groupOfTab.delete(id)
    }
    this.order = normalizeStrip(
      this.order,
      (id) => this.pinned.has(id),
      (id) => this.groupOfTab.get(id) ?? null,
    )
    const used = new Set(this.groupOfTab.values())
    for (const groupId of [...this.groups.keys()]) {
      if (!used.has(groupId)) this.groups.delete(groupId)
    }
  }
}

/**
 * `order` with pinned tabs first and every group's tabs together, gathered where the group's
 * first tab is; otherwise in the same order. A safety net: operations place tabs so that
 * this changes nothing.
 */
export function normalizeStrip<T>(
  order: readonly T[],
  isPinned: (id: T) => boolean,
  groupOf: (id: T) => number | null,
): T[] {
  const result = order.filter(isPinned)
  const placed = new Set<number>()
  for (const id of order) {
    if (isPinned(id)) continue
    const groupId = groupOf(id)
    if (groupId === null) {
      result.push(id)
      continue
    }
    if (placed.has(groupId)) continue
    placed.add(groupId)
    for (const member of order) {
      if (!isPinned(member) && groupOf(member) === groupId) result.push(member)
    }
  }
  return result
}

function insertAt<T>(order: readonly T[], id: T, index: number): T[] {
  const at = clamp(index, 0, order.length)
  return [...order.slice(0, at), id, ...order.slice(at)]
}

function moveTo<T>(order: readonly T[], id: T, toIndex: number): readonly T[] {
  if (!order.includes(id)) return order
  return insertAt(
    order.filter((other) => other !== id),
    id,
    toIndex,
  )
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}
