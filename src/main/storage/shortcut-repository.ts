import type { DatabaseSync } from 'node:sqlite'
import { settled, transaction } from './transaction'

export interface Shortcut {
  readonly id: number
  readonly url: string
  readonly title: string
  /**
   * False for a built-in default the user has not pointed elsewhere: visiting it is not a
   * choice to remember it, so its favicon link goes with history (D-023).
   */
  readonly userChosen: boolean
}

export interface ShortcutChanges {
  readonly url?: string
  readonly title?: string
}

/**
 * New-tab shortcuts in display order. Callers validate and normalise URLs and titles
 * (`shortcutUrlOf`, `shortcutTitleOf`).
 *
 * Promise-based although node:sqlite is synchronous (docs/architecture.md, "Storage").
 */
export interface ShortcutRepository {
  /** Every shortcut, in display order. */
  list(): Promise<Shortcut[]>
  /** Adds a shortcut at the end, unless there are already `max`: then resolves to null. */
  add(
    shortcut: { readonly url: string; readonly title: string },
    max: number,
  ): Promise<Shortcut | null>
  /**
   * Resolves to the updated shortcut, or null if it does not exist. Changing the URL makes a
   * default user-chosen; renaming it does not.
   */
  update(id: number, changes: ShortcutChanges): Promise<Shortcut | null>
  /** Resolves to the removed shortcut, or null if it did not exist. */
  remove(id: number): Promise<Shortcut | null>
  /**
   * Moves a shortcut to `toIndex` (clamped to the list), shifting the others. Resolves to the
   * new order, or null if the shortcut does not exist.
   */
  move(id: number, toIndex: number): Promise<Shortcut[] | null>
}

interface ShortcutRow {
  id: number
  url: string
  title: string
  user_chosen: number
}

const COLUMNS = 'id, url, title, user_chosen'

const toShortcut = (row: unknown): Shortcut | null => {
  if (row === undefined) return null
  const { id, url, title, user_chosen } = row as ShortcutRow
  return { id, url, title, userChosen: user_chosen === 1 }
}

export function createShortcutRepository(
  db: DatabaseSync,
  now: () => number = Date.now,
): ShortcutRepository {
  const selectAll = db.prepare(`SELECT ${COLUMNS} FROM shortcuts ORDER BY position, id`)
  const selectOne = db.prepare(`SELECT ${COLUMNS} FROM shortcuts WHERE id = ?`)
  const countAll = db.prepare('SELECT COUNT(*) AS count FROM shortcuts')
  const nextPosition = db.prepare(
    'SELECT COALESCE(MAX(position) + 1, 0) AS position FROM shortcuts',
  )
  const insert = db.prepare(
    `INSERT INTO shortcuts (url, title, position, user_chosen, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?)
     RETURNING ${COLUMNS}`,
  )
  const updateRow = db.prepare(
    `UPDATE shortcuts
     SET user_chosen = CASE WHEN url = ?1 THEN user_chosen ELSE 1 END, url = ?1, title = ?2,
       updated_at = ?3
     WHERE id = ?4 RETURNING ${COLUMNS}`,
  )
  const deleteRow = db.prepare(`DELETE FROM shortcuts WHERE id = ? RETURNING ${COLUMNS}`)
  const setPosition = db.prepare('UPDATE shortcuts SET position = ? WHERE id = ?')

  const listNow = (): Shortcut[] =>
    selectAll.all().flatMap((row) => {
      const shortcut = toShortcut(row)
      return shortcut === null ? [] : [shortcut]
    })

  return {
    list: () => settled(listNow),

    add: ({ url, title }, max) =>
      settled(() =>
        transaction(db, () => {
          const { count } = countAll.get() as { count: number }
          if (count >= max) return null
          const { position } = nextPosition.get() as { position: number }
          const time = now()
          const added = toShortcut(insert.get(url, title, position, time, time))
          if (added === null) throw new Error('shortcut insert returned no row')
          return added
        }),
      ),

    update: (id, changes) =>
      settled(() =>
        transaction(db, () => {
          const current = toShortcut(selectOne.get(id))
          if (current === null) return null
          return toShortcut(
            updateRow.get(changes.url ?? current.url, changes.title ?? current.title, now(), id),
          )
        }),
      ),

    remove: (id) => settled(() => toShortcut(deleteRow.get(id))),

    move: (id, toIndex) =>
      settled(() =>
        transaction(db, () => {
          const order = listNow()
          const from = order.findIndex((shortcut) => shortcut.id === id)
          const moved = order[from]
          if (moved === undefined) return null
          const rest = order.filter((shortcut) => shortcut.id !== id)
          const index = Math.max(0, Math.min(toIndex, rest.length))
          const next = [...rest.slice(0, index), moved, ...rest.slice(index)]
          // Positions are rewritten densely, so they never drift or collide.
          next.forEach((shortcut, position) => setPosition.run(position, shortcut.id))
          return next
        }),
      ),
  }
}
