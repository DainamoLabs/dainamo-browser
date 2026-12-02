import { readFile } from 'node:fs/promises'

/** One event of a Chromium net-log (`--log-net-log=<path>`), with names instead of codes. */
export interface NetLogEvent {
  readonly type: string
  readonly phase: 'begin' | 'end' | 'none'
  /** Milliseconds, on the log's own clock. */
  readonly time: number
  readonly sourceId: number
  readonly sourceType: string
  readonly params: Readonly<Record<string, unknown>>
}

interface RawNetLog {
  readonly constants: {
    readonly logEventTypes: Readonly<Record<string, number>>
    readonly logSourceType: Readonly<Record<string, number>>
    readonly logEventPhase: Readonly<Record<string, number>>
  }
  readonly events: readonly {
    readonly type: number
    readonly phase: number
    readonly time: string
    readonly source: { readonly id: number; readonly type: number }
    readonly params?: Readonly<Record<string, unknown>>
  }[]
}

const PHASES: Readonly<Record<string, NetLogEvent['phase']>> = {
  PHASE_BEGIN: 'begin',
  PHASE_END: 'end',
  PHASE_NONE: 'none',
}

/**
 * Reads a net-log the app wrote. A log of an app that did not quit cleanly lacks its closing
 * brackets; it is read up to its last complete event.
 */
export async function readNetLog(path: string): Promise<NetLogEvent[]> {
  const text = (await readFile(path, 'utf8')).trimEnd()
  let log: RawNetLog
  try {
    log = JSON.parse(text) as RawNetLog
  } catch {
    // Unfinished: close the events array and the object after the last complete event.
    log = JSON.parse(`${text.replace(/,$/, '')}]}`) as RawNetLog
  }
  const names = (table: Readonly<Record<string, number>>) =>
    new Map(Object.entries(table).map(([name, code]) => [code, name]))
  const types = names(log.constants.logEventTypes)
  const sources = names(log.constants.logSourceType)
  const phases = names(log.constants.logEventPhase)
  return log.events.map((event) => ({
    type: types.get(event.type) ?? String(event.type),
    phase: PHASES[phases.get(event.phase) ?? ''] ?? 'none',
    time: Number(event.time),
    sourceId: event.source.id,
    sourceType: sources.get(event.source.type) ?? String(event.source.type),
    params: event.params ?? {},
  }))
}
