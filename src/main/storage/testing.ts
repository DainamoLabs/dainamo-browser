import type { DatabaseSync } from 'node:sqlite'
import { vi } from 'vitest'
import type { Logger } from '../logging'
import { openMemoryDatabase } from './database'
import { MIGRATIONS } from './migrations'

/** Test-only helpers. Never import from app code. */
type LogFn = Logger['info']

export interface TestLogger extends Logger {
  readonly debug: ReturnType<typeof vi.fn<LogFn>>
  readonly info: ReturnType<typeof vi.fn<LogFn>>
  readonly warn: ReturnType<typeof vi.fn<LogFn>>
  readonly error: ReturnType<typeof vi.fn<LogFn>>
}

export function testLogger(): TestLogger {
  return {
    debug: vi.fn<LogFn>(),
    info: vi.fn<LogFn>(),
    warn: vi.fn<LogFn>(),
    error: vi.fn<LogFn>(),
  }
}

/** A fully migrated in-memory profile database. */
export function openTestDatabase(log: Logger = testLogger()): DatabaseSync {
  const db = openMemoryDatabase(MIGRATIONS, log)
  return db
}
