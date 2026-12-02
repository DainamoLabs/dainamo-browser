/**
 * Incremental parsers for model response streams (D-111): lines, Server-Sent Events
 * (OpenAI, Anthropic, Gemini) and newline-delimited JSON (Ollama). They take text in chunks
 * split anywhere, keep at most one line (or one event) buffered, and throw
 * `StreamFormatError` when a line or an event outgrows its bound, so a hostile or broken
 * server cannot make them buffer without limit. Pure and environment-neutral.
 */

export class StreamFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StreamFormatError'
  }
}

/** Splits text into lines on LF, CRLF or CR (as the SSE spec does), across chunks. */
export class LineSplitter {
  private buffer = ''
  private afterCarriageReturn = false
  private started = false

  constructor(private readonly maxLineLength: number) {}

  /** The complete lines in `chunk` (with what was buffered before it). */
  push(chunk: string): string[] {
    let text = chunk
    if (!this.started && text.length > 0) {
      this.started = true
      if (text.startsWith('\ufeff')) text = text.slice(1)
    }
    const lines: string[] = []
    let start = 0
    for (let index = 0; index < text.length; index += 1) {
      const char = text.charCodeAt(index)
      if (char === 10 /* \n */) {
        if (this.afterCarriageReturn && index === start && this.buffer === '') {
          // The LF of a CRLF whose CR ended the previous line.
          this.afterCarriageReturn = false
          start = index + 1
          continue
        }
        lines.push(this.take(text.slice(start, index)))
        start = index + 1
        this.afterCarriageReturn = false
      } else if (char === 13 /* \r */) {
        lines.push(this.take(text.slice(start, index)))
        start = index + 1
        this.afterCarriageReturn = true
      } else if (this.afterCarriageReturn) {
        this.afterCarriageReturn = false
      }
    }
    const rest = text.slice(start)
    if (this.buffer.length + rest.length > this.maxLineLength) {
      throw new StreamFormatError('a line of the response is too long')
    }
    this.buffer += rest
    return lines
  }

  /** What is left after the last line break (a final line without one), or ''. */
  flush(): string {
    const rest = this.buffer
    this.buffer = ''
    return rest
  }

  private take(tail: string): string {
    if (this.buffer.length + tail.length > this.maxLineLength) {
      throw new StreamFormatError('a line of the response is too long')
    }
    const line = this.buffer + tail
    this.buffer = ''
    return line
  }
}

export interface SseEvent {
  /** The `event:` field, or `message`. */
  readonly event: string
  /** The `data:` lines joined with LF. */
  readonly data: string
}

export interface StreamBounds {
  /** Longest line, in UTF-16 code units. */
  readonly maxLineLength: number
  /** Longest event (all its data lines). */
  readonly maxEventLength: number
}

/**
 * Server-Sent Events, per the WHATWG spec's parsing rules: `data:` lines joined, `event:`
 * names, comments and `id:`/`retry:` ignored, an event dispatched at a blank line, an event
 * without data dropped, and an unfinished event at the end discarded.
 */
export class SseParser {
  private readonly lines: LineSplitter
  private data: string[] = []
  private dataLength = 0
  private event = ''

  constructor(private readonly bounds: StreamBounds) {
    this.lines = new LineSplitter(bounds.maxLineLength)
  }

  push(chunk: string): SseEvent[] {
    const events: SseEvent[] = []
    for (const line of this.lines.push(chunk)) {
      const event = this.line(line)
      if (event !== null) events.push(event)
    }
    return events
  }

  /** The end of the stream: a last line without a line break is read; no event is dispatched. */
  end(): void {
    const rest = this.lines.flush()
    if (rest !== '') this.line(rest)
    this.data = []
    this.dataLength = 0
    this.event = ''
  }

  private line(line: string): SseEvent | null {
    if (line === '') {
      if (this.data.length === 0) {
        this.event = ''
        return null
      }
      const event = {
        event: this.event === '' ? 'message' : this.event,
        data: this.data.join('\n'),
      }
      this.data = []
      this.dataLength = 0
      this.event = ''
      return event
    }
    if (line.startsWith(':')) return null
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') {
      this.dataLength += value.length + 1
      if (this.dataLength > this.bounds.maxEventLength) {
        throw new StreamFormatError('an event of the response is too long')
      }
      this.data.push(value)
    } else if (field === 'event') {
      this.event = value.slice(0, 64)
    }
    return null
  }
}

/** Newline-delimited JSON: one value per non-blank line, parsed. */
export class NdjsonParser {
  private readonly lines: LineSplitter

  constructor(maxLineLength: number) {
    this.lines = new LineSplitter(maxLineLength)
  }

  push(chunk: string): unknown[] {
    return this.lines
      .push(chunk)
      .filter((line) => line.trim() !== '')
      .map(parseJsonLine)
  }

  /** A last value without a line break, if any. */
  end(): unknown[] {
    const rest = this.lines.flush()
    return rest.trim() === '' ? [] : [parseJsonLine(rest)]
  }
}

function parseJsonLine(line: string): unknown {
  try {
    return JSON.parse(line) as unknown
  } catch (error) {
    if (error instanceof SyntaxError) throw new StreamFormatError('the response is not valid JSON')
    throw error
  }
}

/** Parses an SSE event's data as JSON, or throws `StreamFormatError`. */
export function parseEventJson(data: string): unknown {
  return parseJsonLine(data)
}

/** A plain object (not null, not an array), for reading untrusted JSON. */
export function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** A string field of untrusted JSON, or undefined. */
export function stringField(
  record: Readonly<Record<string, unknown>> | null,
  key: string,
): string | undefined {
  const value = record?.[key]
  return typeof value === 'string' ? value : undefined
}

/** A non-negative safe integer field of untrusted JSON, or undefined. */
export function countField(
  record: Readonly<Record<string, unknown>> | null,
  key: string,
): number | undefined {
  const value = record?.[key]
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/** An array field of untrusted JSON, or an empty array. */
export function arrayField(
  record: Readonly<Record<string, unknown>> | null,
  key: string,
): readonly unknown[] {
  const value = record?.[key]
  return Array.isArray(value) ? value : []
}
