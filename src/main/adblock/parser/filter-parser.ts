// The filter list parser's utility process (D-095): parses downloaded lists into a serialized
// engine, off main. It receives list texts only, answers once, and is ended by main. Built on
// its own by electron-vite (`?modulePath`, out/main/chunks/filter-parser-*.js).
import { buildEngine } from '../engine-file'
import type { ParseAnswer } from '../parser-protocol'

const isParseRequest = (value: unknown): value is { lists: string[] } =>
  typeof value === 'object' &&
  value !== null &&
  Array.isArray((value as { lists?: unknown }).lists) &&
  (value as { lists: unknown[] }).lists.every((list) => typeof list === 'string')

const port = process.parentPort
port.once('message', (event) => {
  let answer: ParseAnswer
  try {
    if (!isParseRequest(event.data)) throw new Error('not a parse request')
    answer = { ok: true, engine: buildEngine(event.data.lists).serialize() }
  } catch (error) {
    answer = { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
  port.postMessage(answer)
})
