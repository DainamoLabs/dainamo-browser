import { describe, expect, it } from 'vitest'
import {
  LineSplitter,
  NdjsonParser,
  SseParser,
  StreamFormatError,
  asRecord,
  countField,
  parseEventJson,
} from './stream-parsers'

const BOUNDS = { maxLineLength: 1000, maxEventLength: 2000 }

/** Feeds `text` split at every position pattern given (all sizes 1..n). */
function splits(text: string): string[][] {
  const result: string[][] = [[text]]
  for (const size of [1, 2, 3, 5, 7]) {
    const chunks: string[] = []
    for (let index = 0; index < text.length; index += size)
      chunks.push(text.slice(index, index + size))
    result.push(chunks)
  }
  return result
}

describe('LineSplitter', () => {
  it('splits on LF, CRLF and CR, across any chunking, and strips a leading BOM', () => {
    const text = '\ufeffone\ntwo\r\nthree\rfour\r\n\nfive'
    for (const chunks of splits(text)) {
      const splitter = new LineSplitter(100)
      const lines = chunks.flatMap((chunk) => splitter.push(chunk))
      expect([...lines, splitter.flush()]).toEqual(['one', 'two', 'three', 'four', '', 'five'])
    }
  })

  it('throws when a line outgrows its bound, buffered or not', () => {
    expect(() => new LineSplitter(4).push('12345\n')).toThrow(StreamFormatError)
    const splitter = new LineSplitter(4)
    splitter.push('123')
    expect(() => splitter.push('45')).toThrow(StreamFormatError)
  })
})

describe('SseParser', () => {
  const stream = [
    ': a comment',
    'event: message_start',
    'data: {"a":1}',
    '',
    'id: 7',
    'retry: 100',
    'data: line one',
    'data:line two',
    '',
    'event: ignored-without-data',
    '',
    'data: [DONE]',
    '',
    'data: unfinished',
  ].join('\r\n')

  it('parses events per the spec across any chunking and drops an unfinished one', () => {
    for (const chunks of splits(stream)) {
      const parser = new SseParser(BOUNDS)
      const events = chunks.flatMap((chunk) => parser.push(chunk))
      parser.end()
      expect(events).toEqual([
        { event: 'message_start', data: '{"a":1}' },
        { event: 'message', data: 'line one\nline two' },
        { event: 'message', data: '[DONE]' },
      ])
    }
  })

  it('bounds an event’s data across many lines', () => {
    const parser = new SseParser({ maxLineLength: 100, maxEventLength: 50 })
    expect(() => parser.push('data: 0123456789\n'.repeat(10))).toThrow(StreamFormatError)
  })

  it('survives hostile input without throwing anything but StreamFormatError', () => {
    const parser = new SseParser(BOUNDS)
    const garbage = '\u0000\r\r\n::::\ndata\nevent\n\n\ufeffdata: x\n\n'.repeat(20)
    expect(() => parser.push(garbage)).not.toThrow()
  })
})

describe('NdjsonParser', () => {
  it('parses one JSON value per line across chunks, including a last unterminated one', () => {
    const text = '{"a":1}\n\n{"b":[1,2]}\r\n  \n{"c":"x\\ny"}'
    for (const chunks of splits(text)) {
      const parser = new NdjsonParser(100)
      const values = [...chunks.flatMap((chunk) => parser.push(chunk)), ...parser.end()]
      expect(values).toEqual([{ a: 1 }, { b: [1, 2] }, { c: 'x\ny' }])
    }
  })

  it('turns malformed JSON into StreamFormatError', () => {
    expect(() => new NdjsonParser(100).push('{"a":\n')).toThrow(StreamFormatError)
    expect(() => parseEventJson('nope')).toThrow(StreamFormatError)
  })
})

describe('untrusted JSON readers', () => {
  it('accept only what they say', () => {
    expect(asRecord([])).toBeNull()
    expect(asRecord(null)).toBeNull()
    expect(asRecord({ a: 1 })).toEqual({ a: 1 })
    expect(countField({ n: -1 }, 'n')).toBeUndefined()
    expect(countField({ n: 1.5 }, 'n')).toBeUndefined()
    expect(countField({ n: 3 }, 'n')).toBe(3)
  })
})
