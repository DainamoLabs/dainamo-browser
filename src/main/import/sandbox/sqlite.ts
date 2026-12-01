/**
 * SQLite in the import sandbox (D-088): the official SQLite WebAssembly build, compiled from
 * bytes bundled into the sandbox's script (it fetches nothing). Database files live in its
 * in-memory file system only: main hands over the bytes of its copies, and nothing here can
 * reach a real file.
 */
import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import wasmDataUrl from '@sqlite.org/sqlite-wasm/sqlite3.wasm?inline'

/** A value bound to a statement parameter. */
export type SqlValue = string | number | bigint | null

/** What the readers need from a database: rows as objects, integers as number or bigint. */
export interface SqlDatabase {
  rows(sql: string, params?: readonly SqlValue[]): Iterable<Record<string, unknown>>
  close(): void
}

/** The parts of the sqlite3 module this file uses (its typings omit some of them). */
interface Sqlite3 {
  readonly wasm: {
    alloc(bytes: number): number
    dealloc(pointer: number): void
    heap8u(): Uint8Array
  }
  readonly capi: {
    sqlite3_js_posix_create_file(name: string, data: number, length: number): void
  }
  readonly oo1: { readonly DB: new (filename: string, flags: string) => Oo1Database }
}

interface Oo1Database {
  exec(sql: string): unknown
  prepare(sql: string): Oo1Statement
  close(): void
}

interface Oo1Statement {
  bind(values: readonly SqlValue[]): unknown
  step(): boolean
  get(target: Record<string, unknown>): Record<string, unknown>
  finalize(): unknown
}

/** Allocating in the WebAssembly heap failed: the database is too large for memory. */
export class SqliteMemoryError extends Error {
  constructor() {
    super('not enough memory for the database')
    this.name = 'SqliteMemoryError'
  }
}

/** The database did not open, or its schema could not be read (a torn copy, or not one). */
export class SqliteOpenError extends Error {
  constructor(cause: unknown) {
    super(`open: ${cause instanceof Error ? cause.name : 'error'}`)
    this.name = 'SqliteOpenError'
  }
}

const quiet = () => undefined

let loading: Promise<Sqlite3> | null = null

function decodeDataUrl(url: string): Uint8Array {
  const base64 = url.slice(url.indexOf(',') + 1)
  const text = atob(base64)
  const bytes = new Uint8Array(text.length)
  for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index)
  return bytes
}

/** Loads SQLite once (the bundled WebAssembly module; nothing is fetched). */
export function loadSqlite(): Promise<Sqlite3> {
  loading ??= (async () => {
    // The library reads this once while it starts: no console output from it.
    ;(globalThis as { sqlite3ApiConfig?: unknown }).sqlite3ApiConfig = {
      debug: quiet,
      log: quiet,
      warn: quiet,
      error: quiet,
    }
    const init = sqlite3InitModule as unknown as (options: {
      wasmBinary: Uint8Array
      print: () => void
      printErr: () => void
    }) => Promise<unknown>
    return (await init({
      wasmBinary: decodeDataUrl(wasmDataUrl),
      print: quiet,
      printErr: quiet,
    })) as Sqlite3
  })()
  return loading
}

/** Writes bytes to its in-memory file system, delivered in chunks straight into its heap. */
export interface SqliteFileWriter {
  write(bytes: Uint8Array): void
  /** Creates the file (`size` bytes must have been written). */
  finish(): void
  /** Frees the heap buffer if the file was never finished. */
  discard(): void
}

/**
 * A file of `size` bytes named `name` in SQLite's in-memory file system. The bytes go into
 * one heap buffer as they arrive, then into the file, so the largest database costs about
 * twice its size in the sandbox, never three times (D-088).
 */
export function sqliteFile(sqlite3: Sqlite3, name: string, size: number): SqliteFileWriter {
  // WebAssembly's 32-bit memory, and the C API's `int` length: larger cannot fit.
  if (!Number.isSafeInteger(size) || size < 0 || size >= 2 ** 31) throw new SqliteMemoryError()
  let pointer: number
  try {
    // One byte at least: an empty file still needs a valid pointer.
    pointer = sqlite3.wasm.alloc(Math.max(1, size))
  } catch {
    throw new SqliteMemoryError()
  }
  let written = 0
  let freed = false
  const free = () => {
    if (freed) return
    freed = true
    sqlite3.wasm.dealloc(pointer)
  }
  return {
    write(bytes) {
      if (written + bytes.byteLength > size) throw new RangeError('more bytes than announced')
      // The heap view changes when memory grows: take it fresh for each chunk.
      sqlite3.wasm.heap8u().set(bytes, pointer + written)
      written += bytes.byteLength
    },
    finish() {
      if (written !== size) throw new RangeError('fewer bytes than announced')
      try {
        sqlite3.capi.sqlite3_js_posix_create_file(name, pointer, size)
      } finally {
        free()
      }
    },
    discard: free,
  }
}

/**
 * Opens the in-memory file `name` (with `-wal` and `-journal` next to it when they hold
 * anything): SQLite replays the write-ahead log or rolls back a hot journal itself, all in
 * memory. Exclusive locking lets it read a WAL without shared memory; queries are read-only,
 * and schema code (views, triggers) is not trusted.
 */
export function openSqliteDatabase(sqlite3: Sqlite3, name: string): SqlDatabase {
  let db: Oo1Database | undefined
  try {
    db = new sqlite3.oo1.DB(name, 'w')
    db.exec('PRAGMA locking_mode = EXCLUSIVE')
    db.exec('PRAGMA trusted_schema = OFF')
    db.exec('PRAGMA cell_size_check = ON')
    // Reading the schema fails here for a file that is not a database (or a torn copy).
    db.exec('SELECT count(*) FROM sqlite_schema')
    db.exec('PRAGMA query_only = ON')
  } catch (error) {
    db?.close()
    throw new SqliteOpenError(error)
  }
  const opened = db
  return {
    *rows(sql, params = []) {
      const statement = opened.prepare(sql)
      try {
        if (params.length > 0) statement.bind(params)
        while (statement.step()) yield statement.get({})
      } finally {
        statement.finalize()
      }
    },
    close() {
      opened.close()
    },
  }
}
