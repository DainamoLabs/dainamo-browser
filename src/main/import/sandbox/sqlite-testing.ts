/**
 * Test-only: a database file on disk (with its `-wal` and `-journal` when present) opened
 * the way the import sandbox opens what main sends: bytes into SQLite's in-memory file
 * system, then the WebAssembly SQLite. Never import from app code.
 */
import { readFile } from 'node:fs/promises'
import { loadSqlite, openSqliteDatabase, sqliteFile, type SqlDatabase } from './sqlite'

let opened = 0

async function bytesOf(path: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await readFile(path))
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return null
    throw error
  }
}

/** Writes `bytes` as the in-memory file `name` in chunks, as the sandbox receives them. */
export async function writeSqliteFile(name: string, bytes: Uint8Array, chunk = 4096) {
  const sqlite3 = await loadSqlite()
  const file = sqliteFile(sqlite3, name, bytes.byteLength)
  for (let offset = 0; offset < bytes.byteLength; offset += chunk)
    file.write(bytes.subarray(offset, offset + chunk))
  file.finish()
}

/** Opens the database at `path` (and its side files) through the sandbox's SQLite. */
export async function openDiskDatabase(path: string): Promise<SqlDatabase> {
  const sqlite3 = await loadSqlite()
  opened += 1
  const name = `/test-${String(opened)}.db`
  for (const suffix of ['', '-wal', '-journal']) {
    const bytes = await bytesOf(`${path}${suffix}`)
    if (bytes === null && suffix === '') throw new Error(`no database at ${path}`)
    if (bytes !== null) await writeSqliteFile(`${name}${suffix}`, bytes)
  }
  return openSqliteDatabase(sqlite3, name)
}
