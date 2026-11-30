import type { DatabaseSync } from 'node:sqlite'
import { settled, transaction } from './transaction'

export type DownloadState = 'progressing' | 'completed' | 'cancelled' | 'interrupted'

export interface DownloadRecord {
  readonly id: number
  /** Without credentials (see `downloadUrlOf`). */
  readonly url: string
  readonly filename: string
  /** Where the file is (or will be) saved. Never sent to a page. */
  readonly path: string
  readonly mimeType: string
  readonly totalBytes: number
  readonly receivedBytes: number
  readonly state: DownloadState
  readonly startedAt: number
  readonly endedAt: number | null
}

export interface NewDownload {
  readonly url: string
  readonly filename: string
  readonly path: string
  readonly mimeType: string
  readonly totalBytes: number
  readonly startedAt: number
}

export interface FinishedDownload {
  readonly state: Exclude<DownloadState, 'progressing'>
  readonly path: string
  readonly filename: string
  readonly totalBytes: number
  readonly receivedBytes: number
  readonly endedAt: number
}

/** Downloads kept in the list; older ones are forgotten (the files are not touched). */
export const MAX_DOWNLOAD_RECORDS = 1000

/**
 * The downloads list (dainamo://downloads). A row is added when a download starts and
 * finished when it ends; only the list is stored, never file contents. Promise-based although
 * node:sqlite is synchronous.
 */
export interface DownloadRepository {
  add(download: NewDownload): Promise<DownloadRecord>
  finish(id: number, result: FinishedDownload): Promise<void>
  get(id: number): Promise<DownloadRecord | null>
  /** Newest first. */
  list(limit: number): Promise<DownloadRecord[]>
  /** Removes a finished download from the list; false if there is none with that id. */
  remove(id: number): Promise<boolean>
  /** Removes every finished download; resolves to how many. */
  clearFinished(): Promise<number>
  /**
   * At startup: downloads still marked in progress were cut off by a crash or quit, so they
   * become interrupted; the list is cut to MAX_DOWNLOAD_RECORDS. Resolves to the paths of the
   * downloads that were cut off (their partial files are left over) and the rows pruned.
   */
  recover(endedAt: number): Promise<{ readonly interrupted: string[]; readonly pruned: number }>
}

interface DownloadRow {
  id: number
  url: string
  filename: string
  path: string
  mime_type: string
  total_bytes: number
  received_bytes: number
  state: DownloadState
  started_at: number
  ended_at: number | null
}

const COLUMNS =
  'id, url, filename, path, mime_type, total_bytes, received_bytes, state, started_at, ended_at'

const toRecord = (row: unknown): DownloadRecord | null => {
  if (row === undefined) return null
  const r = row as DownloadRow
  return {
    id: r.id,
    url: r.url,
    filename: r.filename,
    path: r.path,
    mimeType: r.mime_type,
    totalBytes: r.total_bytes,
    receivedBytes: r.received_bytes,
    state: r.state,
    startedAt: r.started_at,
    endedAt: r.ended_at,
  }
}

const records = (rows: unknown[]): DownloadRecord[] =>
  rows.flatMap((row) => {
    const record = toRecord(row)
    return record === null ? [] : [record]
  })

export function createDownloadRepository(db: DatabaseSync): DownloadRepository {
  const insert = db.prepare(
    `INSERT INTO downloads (url, filename, path, mime_type, total_bytes, received_bytes, state, started_at)
     VALUES (?, ?, ?, ?, ?, 0, 'progressing', ?) RETURNING ${COLUMNS}`,
  )
  const update = db.prepare(
    `UPDATE downloads SET state = ?, path = ?, filename = ?, total_bytes = ?, received_bytes = ?,
       ended_at = ? WHERE id = ?`,
  )
  const selectOne = db.prepare(`SELECT ${COLUMNS} FROM downloads WHERE id = ?`)
  const selectPage = db.prepare(
    `SELECT ${COLUMNS} FROM downloads ORDER BY started_at DESC, id DESC LIMIT ?`,
  )
  const deleteFinished = db.prepare("DELETE FROM downloads WHERE id = ? AND state != 'progressing'")
  const deleteAllFinished = db.prepare("DELETE FROM downloads WHERE state != 'progressing'")
  const selectStale = db.prepare("SELECT path FROM downloads WHERE state = 'progressing'")
  const interruptStale = db.prepare(
    "UPDATE downloads SET state = 'interrupted', ended_at = ? WHERE state = 'progressing'",
  )
  const pruneOld = db.prepare(
    `DELETE FROM downloads WHERE id NOT IN (
       SELECT id FROM downloads ORDER BY started_at DESC, id DESC LIMIT ?)`,
  )

  return {
    add: (download) =>
      settled(() => {
        const record = toRecord(
          insert.get(
            download.url,
            download.filename,
            download.path,
            download.mimeType,
            Math.max(0, Math.trunc(download.totalBytes)),
            download.startedAt,
          ),
        )
        if (record === null) throw new Error('download insert returned no row')
        return record
      }),

    finish: (id, result) =>
      settled(() => {
        update.run(
          result.state,
          result.path,
          result.filename,
          Math.max(0, Math.trunc(result.totalBytes)),
          Math.max(0, Math.trunc(result.receivedBytes)),
          result.endedAt,
          id,
        )
      }),

    get: (id) => settled(() => toRecord(selectOne.get(id))),

    list: (limit) => settled(() => records(selectPage.all(limit))),

    remove: (id) => settled(() => Number(deleteFinished.run(id).changes) > 0),

    clearFinished: () => settled(() => Number(deleteAllFinished.run().changes)),

    recover: (endedAt) =>
      settled(() =>
        transaction(db, () => {
          const interrupted = selectStale.all().map((row) => String(row.path))
          interruptStale.run(endedAt)
          const pruned = Number(pruneOld.run(MAX_DOWNLOAD_RECORDS).changes)
          return { interrupted, pruned }
        }),
      ),
  }
}
