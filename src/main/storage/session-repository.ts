import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { cleanTabGroupName, isTabGroupColor, type TabGroupColor } from '@shared/tab-groups'
import type { Logger } from '../logging'
import { sanitizeSessionTab, type SessionTab } from '../tabs/session-entries'
import {
  isPlausibleRect,
  WINDOW_STATES,
  type WindowPlacement,
  type WindowState,
} from '../windows/window-placement'
import { settled, transaction } from './transaction'

/** A saved tab: its back/forward list and the title the tab strip showed. */
export interface SavedTab extends SessionTab {
  readonly title: string
  /** Pinned at the left of the strip (D-055); absent means not pinned. */
  readonly pinned?: boolean
  /** The `key` of the window's group the tab is in (D-064); absent means none. */
  readonly groupKey?: number
}

/** A saved tab group (D-064). */
export interface SavedTabGroup {
  /** Unique within its window; tabs refer to it by `groupKey`. */
  readonly key: number
  readonly name: string
  readonly color: TabGroupColor
  readonly collapsed: boolean
}

/** A saved window: its tabs in strip order and which one was active. */
export interface SavedWindow {
  readonly tabs: readonly SavedTab[]
  /** Index into `tabs`. */
  readonly activeIndex: number
  /** Its size, position and state (D-063); absent for sessions saved before D6. */
  readonly placement?: WindowPlacement
  /** Its tab groups (D-064); absent means none. */
  readonly groups?: readonly SavedTabGroup[]
}

/** Upper bounds on what one save writes, whatever the browser holds. */
export const MAX_SAVED_WINDOWS = 20
export const MAX_SAVED_TABS = 500

/**
 * The saved browsing session (docs/architecture.md, "Session restore"). Each save replaces
 * the whole session in one transaction, so a crash leaves either the previous save or the
 * new one, never a mix. Promise-based although node:sqlite is synchronous.
 */
export interface SessionRepository {
  /** Every saved window in order; rows that fail validation are skipped (and logged). */
  load(): Promise<SavedWindow[]>
  /** Replaces the saved session. */
  save(windows: readonly SavedWindow[]): Promise<void>
  clear(): Promise<void>
}

const storedEntries = z
  .array(z.strictObject({ url: z.string(), title: z.string() }))
  .min(1)
  .max(1000)

interface SessionRow {
  window_ordinal: number
  position: number
  active: number
  title: string
  entries: string
  entry_index: number
  pinned: number
  group_key: number | null
}

interface PlacementRow {
  window_ordinal: number
  x: number
  y: number
  width: number
  height: number
  state: string
}

const isWindowState = (state: string): state is WindowState =>
  (WINDOW_STATES as readonly string[]).includes(state)
interface GroupRow {
  window_ordinal: number
  group_key: number
  name: string
  color: string
  collapsed: number
}

/** Saved groups kept per window at most (each needs a tab, so the tab bound applies). */
const MAX_SAVED_GROUPS = MAX_SAVED_TABS

export function createSessionRepository(db: DatabaseSync, log: Logger): SessionRepository {
  const selectAll = db.prepare(
    'SELECT window_ordinal, position, active, title, entries, entry_index, pinned, group_key FROM session_tabs ORDER BY window_ordinal, position',
  )
  const selectGroups = db.prepare(
    'SELECT window_ordinal, group_key, name, color, collapsed FROM session_tab_groups ORDER BY window_ordinal, group_key',
  )
  const deleteAll = db.prepare('DELETE FROM session_tabs')
  const selectPlacements = db.prepare(
    'SELECT window_ordinal, x, y, width, height, state FROM session_windows',
  )
  const deletePlacements = db.prepare('DELETE FROM session_windows')
  const deleteGroups = db.prepare('DELETE FROM session_tab_groups')
  const insertPlacement = db.prepare(
    'INSERT INTO session_windows (window_ordinal, x, y, width, height, state) VALUES (?, ?, ?, ?, ?, ?)',
  )
  /** Saved placements by window ordinal; implausible rows are skipped (a profile is data). */
  const loadPlacements = () => {
    const placements = new Map<number, WindowPlacement>()
    for (const row of selectPlacements.all() as unknown as PlacementRow[]) {
      const bounds = { x: row.x, y: row.y, width: row.width, height: row.height }
      if (!isPlausibleRect(bounds) || !isWindowState(row.state)) {
        log.warn('skipping an invalid saved window placement', { window: row.window_ordinal })
        continue
      }
      placements.set(row.window_ordinal, { bounds, state: row.state })
    }
    return placements
  }
  const insert = db.prepare(
    'INSERT INTO session_tabs (window_ordinal, position, active, title, entries, entry_index, pinned, group_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
  const insertGroup = db.prepare(
    'INSERT INTO session_tab_groups (window_ordinal, group_key, name, color, collapsed) VALUES (?, ?, ?, ?, ?)',
  )

  /** Each window's valid groups by key (unknown colours skipped, names re-cleaned). */
  const loadGroups = (): Map<number, Map<number, SavedTabGroup>> => {
    const byWindow = new Map<number, Map<number, SavedTabGroup>>()
    for (const row of selectGroups.all() as unknown as GroupRow[]) {
      if (!isTabGroupColor(row.color)) {
        log.warn('skipping a saved tab group with an unknown colour', {
          window: row.window_ordinal,
        })
        continue
      }
      let groups = byWindow.get(row.window_ordinal)
      if (groups === undefined) {
        groups = new Map()
        byWindow.set(row.window_ordinal, groups)
      }
      groups.set(row.group_key, {
        key: row.group_key,
        name: cleanTabGroupName(row.name),
        color: row.color,
        collapsed: row.collapsed === 1,
      })
    }
    return byWindow
  }

  const parseRow = (row: SessionRow): { tab: SavedTab; active: boolean } | null => {
    let json: unknown
    try {
      json = JSON.parse(row.entries)
    } catch (error) {
      log.warn('skipping a saved tab with unreadable entries', {
        window: row.window_ordinal,
        position: row.position,
        error,
      })
      return null
    }
    const parsed = storedEntries.safeParse(json)
    // Stored data is re-sanitised: a profile is data on disk, not trusted input.
    const tab = parsed.success ? sanitizeSessionTab(parsed.data, row.entry_index) : null
    if (tab === null) {
      log.warn('skipping an invalid saved tab', {
        window: row.window_ordinal,
        position: row.position,
      })
      return null
    }
    return {
      tab: {
        ...tab,
        title: row.title.slice(0, 1024),
        ...(row.pinned === 1 && { pinned: true }),
        // Pinned tabs are never grouped; the group must exist (checked by the caller).
        ...(row.pinned !== 1 && row.group_key !== null && { groupKey: row.group_key }),
      },
      active: row.active === 1,
    }
  }

  return {
    load: () =>
      settled(() => {
        const placements = loadPlacements()
        const windows = new Map<
          number,
          { tabs: SavedTab[]; activeIndex: number; placement?: WindowPlacement }
        >()
        const groups = loadGroups()
        for (const row of selectAll.all() as unknown as SessionRow[]) {
          const parsed = parseRow(row)
          if (parsed === null) continue
          let window = windows.get(row.window_ordinal)
          if (window === undefined) {
            const placement = placements.get(row.window_ordinal)
            window = { tabs: [], activeIndex: 0, ...(placement !== undefined && { placement }) }
            windows.set(row.window_ordinal, window)
          }
          if (parsed.active) window.activeIndex = window.tabs.length
          const { groupKey, ...tab } = parsed.tab
          const known = groupKey !== undefined && groups.get(row.window_ordinal)?.has(groupKey)
          window.tabs.push(known === true ? parsed.tab : tab)
        }
        return [...windows].map(([ordinal, window]) => {
          const used = new Set(window.tabs.flatMap((tab) => tab.groupKey ?? []))
          const kept = [...(groups.get(ordinal)?.values() ?? [])].filter((group) =>
            used.has(group.key),
          )
          return kept.length === 0 ? window : { ...window, groups: kept }
        })
      }),

    save: (windows) =>
      settled(() => {
        transaction(db, () => {
          deleteAll.run()
          deletePlacements.run()
          deleteGroups.run()
          let budget = MAX_SAVED_TABS
          windows.slice(0, MAX_SAVED_WINDOWS).forEach((window, ordinal) => {
            const placement = window.placement
            if (placement !== undefined && isPlausibleRect(placement.bounds)) {
              const { x, y, width, height } = placement.bounds
              insertPlacement.run(ordinal, x, y, width, height, placement.state)
            }
            const tabs = window.tabs.slice(0, budget)
            budget -= tabs.length
            const groups = new Map(
              (window.groups ?? []).slice(0, MAX_SAVED_GROUPS).map((group) => [group.key, group]),
            )
            const used = new Set<number>()
            tabs.forEach((tab, position) => {
              const groupKey =
                tab.pinned !== true && tab.groupKey !== undefined && groups.has(tab.groupKey)
                  ? tab.groupKey
                  : null
              if (groupKey !== null) used.add(groupKey)
              insert.run(
                ordinal,
                position,
                position === window.activeIndex ? 1 : 0,
                tab.title.slice(0, 1024),
                JSON.stringify(tab.entries.map(({ url, title }) => ({ url, title }))),
                tab.index,
                tab.pinned === true ? 1 : 0,
                groupKey,
              )
            })
            for (const key of used) {
              const group = groups.get(key)
              if (group === undefined) continue
              insertGroup.run(
                ordinal,
                key,
                cleanTabGroupName(group.name),
                group.color,
                group.collapsed ? 1 : 0,
              )
            }
          })
        })
      }),

    clear: () =>
      settled(() => {
        transaction(db, () => {
          deleteAll.run()
          deletePlacements.run()
          deleteGroups.run()
        })
      }),
  }
}
