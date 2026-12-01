import { describe, expect, it } from 'vitest'
import { BplistError, parseBplist, PlistDate, type PlistDict } from './bplist'
import { buildBplist, encodeBplist, type RawPlistObject } from './bplist-testing'

describe('parseBplist', () => {
  it('reads every value type Safari writes', () => {
    const bytes = encodeBplist({
      string: 'Bookmarks',
      unicode: 'Café ☕ 𝄞',
      int: 42,
      negative: -7,
      large: 2 ** 40,
      real: 1.5,
      yes: true,
      no: false,
      nothing: null,
      data: Uint8Array.from([1, 2, 3]),
      list: ['a', 1, ['nested']],
      long: 'x'.repeat(300),
    })
    const value = parseBplist(bytes) as PlistDict
    expect(value.string).toBe('Bookmarks')
    expect(value.unicode).toBe('Café ☕ 𝄞')
    expect(value.int).toBe(42)
    expect(value.negative).toBe(-7)
    expect(value.large).toBe(2 ** 40)
    expect(value.real).toBe(1.5)
    expect(value.yes).toBe(true)
    expect(value.no).toBe(false)
    expect(value.nothing).toBeNull()
    expect(value.data).toEqual(Uint8Array.from([1, 2, 3]))
    expect(value.list).toEqual(['a', 1, ['nested']])
    expect(value.long).toBe('x'.repeat(300))
    // Dictionaries have no prototype: `__proto__` and `constructor` are plain keys.
    expect(Object.getPrototypeOf(value)).toBeNull()
  })

  it('reads dates and keeps dangerous keys as data', () => {
    const objects: RawPlistObject[] = [
      { kind: 'dict', keys: [1, 2], values: [3, 4] },
      { kind: 'string', value: '__proto__' },
      { kind: 'string', value: 'when' },
      { kind: 'string', value: 'polluted' },
      { kind: 'date', value: 100 },
    ]
    const value = parseBplist(buildBplist(objects)) as PlistDict
    expect(Object.keys(value)).toEqual(['__proto__', 'when'])
    expect(value.when).toEqual(new PlistDate(100))
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined()
  })

  it('decodes an object referred to from many places once', () => {
    // 30 levels, each an array referring twice to the level below: 2^30 leaves if expanded.
    const objects: RawPlistObject[] = []
    for (let level = 0; level < 30; level += 1) {
      objects.push({ kind: 'array', items: [level + 1, level + 1] })
    }
    objects.push({ kind: 'string', value: 'leaf' })
    const started = performance.now()
    const value = parseBplist(buildBplist(objects))
    expect(performance.now() - started).toBeLessThan(100)
    expect(Array.isArray(value)).toBe(true)
  })

  it.each([
    ['an empty file', new Uint8Array()],
    ['another format', new TextEncoder().encode(`<?xml version="1.0"?>${' '.repeat(64)}`)],
    ['bplist15', Uint8Array.from([...encodeBplist('x')].map((b, i) => (i === 7 ? 0x35 : b)))],
  ])('refuses %s', (_name, bytes) => {
    expect(() => parseBplist(bytes)).toThrow(BplistError)
  })

  it('refuses cycles, deep nesting and references out of range', () => {
    const cycle: RawPlistObject[] = [
      { kind: 'array', items: [1] },
      { kind: 'array', items: [0] },
    ]
    expect(() => parseBplist(buildBplist(cycle))).toThrow(/cycle/)

    const deep: RawPlistObject[] = []
    for (let level = 0; level < 100; level += 1) deep.push({ kind: 'array', items: [level + 1] })
    deep.push({ kind: 'null' })
    expect(() => parseBplist(buildBplist(deep))).toThrow(/deeply/)

    const dangling: RawPlistObject[] = [{ kind: 'array', items: [5] }]
    expect(() => parseBplist(buildBplist(dangling))).toThrow(/out of range/)

    const badKey: RawPlistObject[] = [
      { kind: 'dict', keys: [1], values: [1] },
      { kind: 'int', value: 3 },
    ]
    expect(() => parseBplist(buildBplist(badKey))).toThrow(/key/)
  })

  it('refuses lengths and offsets that point outside the file', () => {
    const bytes = encodeBplist({ title: 'x'.repeat(40) })
    // The trailer's object count, top object and table offset.
    const view = new DataView(bytes.buffer)
    const tooMany = bytes.slice()
    new DataView(tooMany.buffer).setBigUint64(bytes.length - 24, 1n << 40n)
    expect(() => parseBplist(tooMany)).toThrow(BplistError)
    const badTop = bytes.slice()
    new DataView(badTop.buffer).setBigUint64(bytes.length - 16, 999n)
    expect(() => parseBplist(badTop)).toThrow(BplistError)
    const badTable = bytes.slice()
    new DataView(badTable.buffer).setBigUint64(bytes.length - 8, BigInt(bytes.length))
    expect(() => parseBplist(badTable)).toThrow(BplistError)
    // A string whose length runs past the object data.
    const tableOffset = Number(view.getBigUint64(bytes.length - 8))
    const longString = bytes.slice()
    const stringAt = longString.indexOf(0x5f)
    expect(stringAt).toBeGreaterThan(0)
    longString[stringAt + 2] = 0xff
    expect(stringAt + 2).toBeLessThan(tableOffset)
    expect(() => parseBplist(longString)).toThrow(BplistError)
    // Cut short anywhere.
    for (let length = 0; length < bytes.length; length += 7) {
      expect(() => parseBplist(bytes.subarray(0, length))).toThrow(BplistError)
    }
  })
})

/** A small deterministic generator (xorshift32), so a failure can be replayed. */
function random(seed: number) {
  let state = seed >>> 0 || 1
  return () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 0x100000000
  }
}

describe('parseBplist fuzzing', () => {
  const sample = encodeBplist({
    Children: [
      {
        WebBookmarkType: 'WebBookmarkTypeList',
        Title: 'BookmarksBar',
        Children: [
          {
            WebBookmarkType: 'WebBookmarkTypeLeaf',
            URLString: 'https://a.example/',
            URIDictionary: { title: 'Ä' },
          },
        ],
      },
    ],
    WebBookmarkFileVersion: 1,
    Sync: Uint8Array.from([0, 1, 2]),
  })

  it('throws only BplistError for 20,000 mutated files, quickly', () => {
    const next = random(0x5eed)
    const started = performance.now()
    let parsed = 0
    for (let round = 0; round < 20_000; round += 1) {
      const bytes = sample.slice()
      const flips = 1 + Math.floor(next() * 8)
      for (let flip = 0; flip < flips; flip += 1) {
        const at = Math.floor(next() * bytes.length)
        bytes[at] = Math.floor(next() * 256)
      }
      try {
        parseBplist(bytes)
        parsed += 1
      } catch (error) {
        if (!(error instanceof BplistError)) throw error
      }
    }
    // Some mutations hit only string bytes and still parse.
    expect(parsed).toBeGreaterThan(0)
    expect(performance.now() - started).toBeLessThan(10_000)
  })

  it('throws only BplistError for random bytes behind a valid header and trailer shape', () => {
    const next = random(0xbeef)
    for (let round = 0; round < 5_000; round += 1) {
      const length = 41 + Math.floor(next() * 400)
      const bytes = new Uint8Array(length)
      for (let index = 0; index < length; index += 1) bytes[index] = Math.floor(next() * 256)
      bytes.set(new TextEncoder().encode('bplist00'))
      // Plausible sizes, so parsing gets past the trailer checks some of the time.
      bytes[length - 26] = [1, 2, 4, 8][Math.floor(next() * 4)] ?? 1
      bytes[length - 25] = [1, 2][Math.floor(next() * 2)] ?? 1
      try {
        parseBplist(bytes)
      } catch (error) {
        if (!(error instanceof BplistError)) throw error
      }
    }
  })
})
