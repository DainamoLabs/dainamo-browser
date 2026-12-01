import {
  MAX_DOWNLOAD_RECORDS,
  type DownloadRecord,
  type DownloadRepository,
} from './download-repository'

/**
 * The downloads list of a private browsing session (D-051): the same contract as the
 * profile's repository, held in memory only, so a private window's downloads are listed
 * while it is open and never reach the profile. The files themselves are the user's.
 */
export function createMemoryDownloadRepository(): DownloadRepository {
  const rows = new Map<number, DownloadRecord>()
  let nextId = 1

  /** Newest first, as the profile's repository orders them. */
  const newestFirst = () =>
    [...rows.values()].sort((a, b) => b.startedAt - a.startedAt || b.id - a.id)

  return {
    add(download) {
      const record: DownloadRecord = {
        id: nextId++,
        url: download.url,
        filename: download.filename,
        path: download.path,
        mimeType: download.mimeType,
        totalBytes: Math.max(0, Math.trunc(download.totalBytes)),
        receivedBytes: 0,
        state: 'progressing',
        startedAt: download.startedAt,
        endedAt: null,
      }
      rows.set(record.id, record)
      for (const old of newestFirst().slice(MAX_DOWNLOAD_RECORDS)) rows.delete(old.id)
      return Promise.resolve(record)
    },
    finish(id, result) {
      const row = rows.get(id)
      if (row !== undefined) {
        rows.set(id, {
          ...row,
          state: result.state,
          path: result.path,
          filename: result.filename,
          totalBytes: Math.max(0, Math.trunc(result.totalBytes)),
          receivedBytes: Math.max(0, Math.trunc(result.receivedBytes)),
          endedAt: result.endedAt,
        })
      }
      return Promise.resolve()
    },
    get: (id) => Promise.resolve(rows.get(id) ?? null),
    list: (limit) => Promise.resolve(newestFirst().slice(0, Math.max(0, limit))),
    remove(id) {
      const row = rows.get(id)
      if (row === undefined || row.state === 'progressing') return Promise.resolve(false)
      rows.delete(id)
      return Promise.resolve(true)
    },
    clearFinished() {
      let removed = 0
      for (const row of [...rows.values()]) {
        if (row.state === 'progressing') continue
        rows.delete(row.id)
        removed += 1
      }
      return Promise.resolve(removed)
    },
    // Nothing survives a restart, so there is nothing to recover.
    recover: () => Promise.resolve({ interrupted: [], pruned: 0 }),
  }
}
