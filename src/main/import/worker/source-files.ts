import { constants } from 'node:fs'
import { copyFile, open, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ImportFailure } from '@shared/import'

/**
 * Reading another browser's files in the import process (D-071): regular files only, size
 * bounded, never written to. Databases are copied into the job's private temporary folder
 * first (the browser may hold them open, in WAL mode) and the copy is opened read-only.
 */

/** Why a source could not be read, in the terms the settings page explains. */
export class ImportReadError extends Error {
  constructor(
    readonly reason: ImportFailure,
    detail: string,
  ) {
    super(detail)
    this.name = 'ImportReadError'
  }
}

/**
 * The failure an fs error means. macOS answers EPERM when privacy protection (TCC) keeps an
 * app out of a folder such as `~/Library/Safari`: that needs Full Disk Access. EACCES is an
 * ordinary permission problem; EBUSY and EAGAIN a file another program holds (Windows).
 */
export function failureOf(error: unknown): ImportFailure {
  const code = (error as { code?: unknown } | null)?.code
  switch (code) {
    case 'ENOENT':
    case 'ENOTDIR':
      return 'not-found'
    case 'EPERM':
      return 'needs-access'
    case 'EACCES':
    case 'EBUSY':
    case 'EAGAIN':
    case 'ELOOP':
    case 'EISDIR':
      return 'unreadable'
    default:
      return 'failed'
  }
}

/** `stat`, with fs errors turned into ImportReadError. */
async function regularFile(path: string, maxBytes: number): Promise<number> {
  let info
  try {
    info = await stat(path)
  } catch (error) {
    throw new ImportReadError(
      failureOf(error),
      `stat ${String((error as { code?: unknown }).code)}`,
    )
  }
  // A FIFO or device would block or never end; a folder is not a file.
  if (!info.isFile()) throw new ImportReadError('invalid', 'not a regular file')
  if (info.size > maxBytes) throw new ImportReadError('too-large', 'file too large')
  return info.size
}

/**
 * Reads a whole file of at most `maxBytes`. Refuses non-regular files (checked before
 * opening, and opened non-blocking in case it is swapped in between) and files that grow
 * past the size they had.
 */
export async function readSourceFile(path: string, maxBytes: number): Promise<Buffer> {
  await regularFile(path, maxBytes)
  let handle
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  } catch (error) {
    throw new ImportReadError(
      failureOf(error),
      `open ${String((error as { code?: unknown }).code)}`,
    )
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new ImportReadError('invalid', 'not a regular file')
    if (info.size > maxBytes) throw new ImportReadError('too-large', 'file too large')
    // One byte more than the size, to notice growth. A read may return fewer bytes than
    // asked, so read until end of file or until the buffer is full.
    const buffer = Buffer.alloc(info.size + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (bytesRead === 0) return buffer.subarray(0, length)
      length += bytesRead
    }
    throw new ImportReadError('unreadable', 'the file grew while it was read')
  } catch (error) {
    if (error instanceof ImportReadError) throw error
    throw new ImportReadError(
      failureOf(error),
      `read ${String((error as { code?: unknown }).code)}`,
    )
  } finally {
    await handle.close()
  }
}

/** A copied database, open read-only; `close` closes it and deletes the copy. */
export interface CopiedDatabase {
  readonly db: DatabaseSync
  close(): Promise<void>
}

let copies = 0

/** How files are copied (`copyFile`; tests pass one that fails in chosen ways). */
export type CopyFile = (from: string, to: string, mode: number) => Promise<void>

/**
 * The side file a running browser keeps next to its database: `-wal` (write-ahead log:
 * Firefox, Safari) or `-journal` (rollback journal: Chrome). Its size, or 0 when there is
 * none.
 */
async function sideFile(path: string, maxBytes: number): Promise<number> {
  try {
    return await regularFile(path, maxBytes)
  } catch (error) {
    // None (the browser is closed, or between transactions): the database alone is complete.
    if (error instanceof ImportReadError && error.reason === 'not-found') return 0
    throw error
  }
}

/**
 * Copies the SQLite database at `path` into `tempDir` with its `-wal` and `-journal` files
 * and opens the copy (D-071). The originals are only ever read. Refuses databases larger
 * than `maxBytes` (all files together).
 *
 * A browser may write while the files are copied. The side files are copied **first**: a
 * WAL copied before the database can only hold frames the database copy may already have
 * (applying them again is harmless), and a journal copied first can only roll the database
 * copy back to an earlier consistent state. A copy that still does not open as a database
 * (torn by a write in between) is made once more before the file counts as invalid.
 */
export async function copyDatabase(
  path: string,
  tempDir: string,
  maxBytes: number,
  copy: CopyFile = copyFile,
): Promise<CopiedDatabase> {
  try {
    return await copyOnce(path, tempDir, maxBytes, copy)
  } catch (error) {
    // Only a copy that did not open as a database is made again.
    if (!(error instanceof ImportReadError) || !error.message.startsWith('open:')) throw error
    return copyOnce(path, tempDir, maxBytes, copy)
  }
}

async function copyOnce(
  path: string,
  tempDir: string,
  maxBytes: number,
  copy: CopyFile,
): Promise<CopiedDatabase> {
  const size = await regularFile(path, maxBytes)
  copies += 1
  const target = join(tempDir, `${String(copies)}-${basename(path)}`)
  const remove = () =>
    Promise.all(
      ['', '-wal', '-shm', '-journal'].map((suffix) => rm(`${target}${suffix}`, { force: true })),
    )
  let journal = false
  try {
    let copied = 0
    for (const suffix of ['-wal', '-journal']) {
      const sideSize = await sideFile(`${path}${suffix}`, maxBytes - size)
      if (sideSize === 0) continue
      await copy(`${path}${suffix}`, `${target}${suffix}`, constants.COPYFILE_EXCL)
      copied += (await stat(`${target}${suffix}`)).size
      if (suffix === '-journal') journal = true
    }
    await copy(path, target, constants.COPYFILE_EXCL)
    // The originals may have grown between the size check and the copy.
    copied += (await stat(target)).size
    if (copied > maxBytes) throw new ImportReadError('too-large', 'database too large')
  } catch (error) {
    await remove()
    if (error instanceof ImportReadError) throw error
    throw new ImportReadError(
      failureOf(error),
      `copy ${String((error as { code?: unknown }).code)}`,
    )
  }
  let db: DatabaseSync | undefined
  try {
    // A journal is rolled back when the copy is first read, which needs write access to
    // the copy (never to the original); queries stay read-only either way.
    db = new DatabaseSync(target, { readOnly: !journal })
    if (journal) db.exec('PRAGMA query_only = ON')
    // Reading the schema fails here for a file that is not a database (or a torn copy).
    db.prepare('SELECT count(*) FROM sqlite_schema').get()
  } catch (error) {
    if (db?.isOpen === true) db.close()
    await remove()
    throw new ImportReadError('invalid', `open: ${error instanceof Error ? error.name : 'error'}`)
  }
  const opened = db
  return {
    db: opened,
    async close() {
      if (opened.isOpen) opened.close()
      await remove()
    },
  }
}

/** Whether `table` has `column` (browser schemas change between versions). */
export function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare(`SELECT name FROM pragma_table_info(?)`).all(table) as {
    name: string
  }[]
  return rows.some((row) => row.name === column)
}
