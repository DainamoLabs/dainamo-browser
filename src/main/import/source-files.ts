import { constants } from 'node:fs'
import { copyFile, open, rm, stat, type FileHandle } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { ImportFailure } from '@shared/import'
import type { SourcePart } from './protocol'

/**
 * Reading another browser's files, in main (D-071, D-087): regular files only, size
 * bounded, never written to, never parsed here. Databases are copied into the job's private
 * temporary folder first (the browser may hold them open, in WAL mode), and the copies are
 * what main reads and hands to the import sandbox, which alone opens them.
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
  if (error instanceof ImportReadError) return error.reason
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

const readError = (what: string, error: unknown) =>
  error instanceof ImportReadError
    ? error
    : new ImportReadError(failureOf(error), `${what} ${String((error as { code?: unknown }).code)}`)

/** `stat`, with fs errors turned into ImportReadError. */
async function regularFile(path: string, maxBytes: number): Promise<number> {
  let info
  try {
    info = await stat(path)
  } catch (error) {
    throw readError('stat', error)
  }
  // A FIFO or device would block or never end; a folder is not a file.
  if (!info.isFile()) throw new ImportReadError('invalid', 'not a regular file')
  if (info.size > maxBytes) throw new ImportReadError('too-large', 'file too large')
  return info.size
}

/** One file of a source, open for reading. */
interface OpenPart {
  readonly part: SourcePart
  readonly size: number
  readonly handle: FileHandle
}

/**
 * Opens a file of at most `maxBytes` for reading. Refuses non-regular files (checked before
 * opening, and opened non-blocking in case it is swapped in between).
 */
async function openPart(part: SourcePart, path: string, maxBytes: number): Promise<OpenPart> {
  await regularFile(path, maxBytes)
  let handle
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  } catch (error) {
    throw readError('open', error)
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new ImportReadError('invalid', 'not a regular file')
    if (info.size > maxBytes) throw new ImportReadError('too-large', 'file too large')
    return { part, size: info.size, handle }
  } catch (error) {
    await handle.close()
    throw readError('stat', error)
  }
}

/** A source's files, open: their sizes, then their bytes in chunks. */
export interface SourceStream {
  readonly parts: readonly { readonly part: SourcePart; readonly size: number }[]
  /**
   * The bytes of every part in order, in chunks of at most `chunkBytes`: exactly each
   * part's size. Throws ImportReadError if a file shrinks or grows while it is read.
   */
  chunks(chunkBytes: number): AsyncGenerator<Uint8Array<ArrayBuffer>>
  /** Closes the files and deletes the copies (idempotent). */
  close(): Promise<void>
}

function streamOf(parts: readonly OpenPart[], cleanup: () => Promise<void>): SourceStream {
  let closed = false
  return {
    parts: parts.map(({ part, size }) => ({ part, size })),
    async *chunks(chunkBytes) {
      for (const { handle, size } of parts) {
        let position = 0
        while (position < size) {
          const chunk = new Uint8Array(Math.min(chunkBytes, size - position))
          // A read may return fewer bytes than asked: fill the chunk.
          let filled = 0
          while (filled < chunk.length) {
            let bytesRead
            try {
              ;({ bytesRead } = await handle.read(chunk, filled, chunk.length - filled, position))
            } catch (error) {
              throw readError('read', error)
            }
            if (bytesRead === 0) throw new ImportReadError('unreadable', 'the file shrank')
            filled += bytesRead
            position += bytesRead
          }
          yield chunk
        }
        // One more byte would mean the file grew past the size announced.
        const probe = new Uint8Array(1)
        const { bytesRead } = await handle.read(probe, 0, 1, size).catch((error: unknown) => {
          throw readError('read', error)
        })
        if (bytesRead !== 0)
          throw new ImportReadError('unreadable', 'the file grew while it was read')
      }
    },
    async close() {
      if (closed) return
      closed = true
      await Promise.all(parts.map(({ handle }) => handle.close()))
      await cleanup()
    },
  }
}

/** A bookmark file (HTML, Chrome's JSON, Safari's plist), read in place. */
export async function openFileSource(path: string, maxBytes: number): Promise<SourceStream> {
  return streamOf([await openPart('file', path, maxBytes)], () => Promise.resolve())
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
 * and opens the copies for reading (D-071). The originals are only ever read; nothing here
 * opens them as databases (the sandbox does, D-087). Refuses databases larger than
 * `maxBytes` (all files together). `close` deletes the copies.
 *
 * A browser may write while the files are copied. The side files are copied **first**: a
 * WAL copied before the database can only hold frames the database copy may already have
 * (applying them again is harmless), and a journal copied first can only roll the database
 * copy back to an earlier consistent state. A copy that still does not open as a database
 * (torn by a write in between) is asked for once more by the sandbox.
 */
export async function copyDatabase(
  path: string,
  tempDir: string,
  maxBytes: number,
  copy: CopyFile = copyFile,
): Promise<SourceStream> {
  const size = await regularFile(path, maxBytes)
  copies += 1
  const target = join(tempDir, `${String(copies)}-${basename(path)}`)
  const remove = async () => {
    await Promise.all(
      ['', '-wal', '-journal'].map((suffix) => rm(`${target}${suffix}`, { force: true })),
    )
  }
  const copied: { part: SourcePart; path: string }[] = []
  const opened: OpenPart[] = []
  try {
    for (const [suffix, part] of [
      ['-wal', 'wal'],
      ['-journal', 'journal'],
    ] as const) {
      const sideSize = await sideFile(`${path}${suffix}`, maxBytes - size)
      if (sideSize === 0) continue
      await copy(`${path}${suffix}`, `${target}${suffix}`, constants.COPYFILE_EXCL)
      copied.push({ part, path: `${target}${suffix}` })
    }
    await copy(path, target, constants.COPYFILE_EXCL)
    copied.unshift({ part: 'database', path: target })
    // The originals may have grown between the size checks and the copies.
    for (const file of copied) opened.push(await openPart(file.part, file.path, maxBytes))
    const total = opened.reduce((sum, part) => sum + part.size, 0)
    if (total > maxBytes) throw new ImportReadError('too-large', 'database too large')
  } catch (error) {
    await Promise.all(opened.map(({ handle }) => handle.close()))
    await remove()
    throw readError('copy', error)
  }
  return streamOf(opened, remove)
}
