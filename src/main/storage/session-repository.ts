import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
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
}

/** A saved window: its tabs in strip order and which one was active. */
export interface SavedWindow {
  readonly tabs: readonly SavedTab[]
  /** Index into `tabs`. */
  readonly activeIndex: number
  /** Its size, position and state (D-063); absent for sessions saved before D6. */
  readonly placement?: WindowPlacement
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

export function createSessionRepository(db: DatabaseSync, log: Logger): SessionRepository {
  const selectAll = db.prepare(
    'SELECT window_ordinal, position, active, title, entries, entry_index, pinned FROM session_tabs ORDER BY window_ordinal, position',
  )
  const deleteAll = db.prepare('DELETE FROM session_tabs')
  const selectPlacements = db.prepare(
    'SELECT window_ordinal, x, y, width, height, state FROM session_windows',
  )
  const deletePlacements = db.prepare('DELETE FROM session_windows')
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
    'INSERT INTO session_tabs (window_ordinal, position, active, title, entries, entry_index, pinned) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )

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
      tab: { ...tab, title: row.title.slice(0, 1024), ...(row.pinned === 1 && { pinned: true }) },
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
          window.tabs.push(parsed.tab)
        }
        return [...windows.values()]
      }),

    save: (windows) =>
      settled(() => {
        transaction(db, () => {
          deleteAll.run()
          deletePlacements.run()
          let budget = MAX_SAVED_TABS
          windows.slice(0, MAX_SAVED_WINDOWS).forEach((window, ordinal) => {
            const placement = window.placement
            if (placement !== undefined && isPlausibleRect(placement.bounds)) {
              const { x, y, width, height } = placement.bounds
              insertPlacement.run(ordinal, x, y, width, height, placement.state)
            }
            const tabs = window.tabs.slice(0, budget)
            budget -= tabs.length
            tabs.forEach((tab, position) => {
              insert.run(
                ordinal,
                position,
                position === window.activeIndex ? 1 : 0,
                tab.title.slice(0, 1024),
                JSON.stringify(tab.entries.map(({ url, title }) => ({ url, title }))),
                tab.index,
                tab.pinned === true ? 1 : 0,
              )
            })
          })
        })
      }),

    clear: () =>
      settled(() => {
        transaction(db, () => {
          deleteAll.run()
          deletePlacements.run()
        })
      }),
  }
}
