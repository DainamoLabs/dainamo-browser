/**
 * A small, strict reader for Apple's binary property lists (`bplist00`), enough for
 * Safari's `Bookmarks.plist` (D-072). The file is untrusted: every offset, length and
 * reference is checked against the file before it is used, nesting is bounded, a reference
 * cycle is an error, and an object referenced from many places is decoded once (so a small
 * file cannot expand into a huge tree). Anything unexpected throws `BplistError`.
 *
 * Format (Apple's CFBinaryPList.c): an 8-byte header, the objects, an offset table and a
 * 32-byte trailer giving the offset and reference sizes, the object count, the top object
 * and where the offset table starts. Each object starts with a marker byte whose high nibble
 * is its type and whose low nibble is a length or size.
 */

export type PlistValue =
  | null
  | boolean
  | number
  | bigint
  | string
  | Uint8Array
  | PlistDate
  | PlistUid
  | readonly PlistValue[]
  | PlistDict

/** A dictionary, with a null prototype so keys like `__proto__` are plain keys. */
export interface PlistDict {
  readonly [key: string]: PlistValue
}

/** A date: seconds since 2001-01-01 00:00:00 UTC, as stored. */
export class PlistDate {
  constructor(readonly secondsSince2001: number) {}
}

/** A keyed-archiver UID (not used by Safari's bookmarks, but valid in the format). */
export class PlistUid {
  constructor(readonly value: number) {}
}

export class BplistError extends Error {
  constructor(message: string) {
    super(`not a valid binary property list: ${message}`)
    this.name = 'BplistError'
  }
}

export interface BplistLimits {
  /** Most objects the file may declare. */
  readonly maxObjects: number
  /** Deepest nesting of arrays and dictionaries. */
  readonly maxDepth: number
}

export const DEFAULT_BPLIST_LIMITS: BplistLimits = { maxObjects: 2_000_000, maxDepth: 64 }

const HEADER = 'bplist00'
const TRAILER_LENGTH = 32

/** Parses a binary property list and returns its top object. */
export function parseBplist(
  bytes: Uint8Array,
  limits: BplistLimits = DEFAULT_BPLIST_LIMITS,
): PlistValue {
  if (bytes.length < HEADER.length + TRAILER_LENGTH + 1) throw new BplistError('too short')
  for (let index = 0; index < HEADER.length; index += 1) {
    // Version "00" only: the "bplist15"/"bplist16" variants are not written by Safari.
    if (bytes[index] !== HEADER.charCodeAt(index)) throw new BplistError('bad header')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const trailer = bytes.length - TRAILER_LENGTH
  const offsetSize = bytes[trailer + 6] ?? 0
  const refSize = bytes[trailer + 7] ?? 0
  const objectCount = readSize(view, trailer + 8)
  const topObject = readSize(view, trailer + 16)
  const tableOffset = readSize(view, trailer + 24)

  if (![1, 2, 4, 8].includes(offsetSize)) throw new BplistError('bad offset size')
  if (![1, 2, 4, 8].includes(refSize)) throw new BplistError('bad reference size')
  if (objectCount < 1 || objectCount > limits.maxObjects || objectCount > bytes.length) {
    throw new BplistError('object count')
  }
  if (topObject >= objectCount) throw new BplistError('top object out of range')
  // Objects sit between the header and the offset table, which ends before the trailer.
  if (tableOffset < HEADER.length || tableOffset + objectCount * offsetSize > trailer) {
    throw new BplistError('offset table out of range')
  }

  const offsetOf = (ref: number): number => {
    if (ref < 0 || ref >= objectCount) throw new BplistError('reference out of range')
    const offset = readUint(view, tableOffset + ref * offsetSize, offsetSize)
    if (offset < HEADER.length || offset >= tableOffset) {
      throw new BplistError('object offset out of range')
    }
    return offset
  }

  /** Reads a length that follows a marker whose low nibble is 0xF: an int object. */
  const lengthAt = (marker: number, at: number): { length: number; start: number } => {
    const low = marker & 0x0f
    if (low !== 0x0f) return { length: low, start: at + 1 }
    const intMarker = bytes[at + 1]
    if (intMarker === undefined || intMarker >> 4 !== 0x1) throw new BplistError('bad length')
    const size = 1 << (intMarker & 0x0f)
    if (size > 8) throw new BplistError('bad length')
    const length = readUint(view, at + 2, size, tableOffset)
    return { length, start: at + 2 + size }
  }

  /** The end of an object's data must stay before the offset table. */
  const within = (start: number, length: number): void => {
    if (!Number.isSafeInteger(start + length) || start + length > tableOffset) {
      throw new BplistError('object runs past its data')
    }
  }

  const decoded = new Map<number, PlistValue>()
  const inProgress = new Set<number>()

  const refsAt = (start: number, count: number): number[] => {
    within(start, count * refSize)
    const refs: number[] = []
    for (let index = 0; index < count; index += 1) {
      refs.push(readUint(view, start + index * refSize, refSize))
    }
    return refs
  }

  // Each object is decoded once (results are cached by reference), so the work is bounded
  // by the file's size however often an object is referred to.
  const decode = (ref: number, depth: number): PlistValue => {
    if (decoded.has(ref)) return decoded.get(ref) ?? null
    if (inProgress.has(ref)) throw new BplistError('reference cycle')
    if (depth > limits.maxDepth) throw new BplistError('nested too deeply')
    const at = offsetOf(ref)
    const marker = bytes[at] ?? 0
    const type = marker >> 4
    const low = marker & 0x0f
    let value: PlistValue
    switch (type) {
      case 0x0:
        if (marker === 0x00) value = null
        else if (marker === 0x08) value = false
        else if (marker === 0x09) value = true
        else throw new BplistError('unknown simple value')
        break
      case 0x1: {
        // 1, 2, 4 or 8 bytes; 8-byte integers are signed. 16-byte integers are refused.
        if (low > 3) throw new BplistError('integer too large')
        const size = 1 << low
        within(at + 1, size)
        if (size === 8) {
          const big = view.getBigInt64(at + 1)
          value =
            big >= BigInt(Number.MIN_SAFE_INTEGER) && big <= BigInt(Number.MAX_SAFE_INTEGER)
              ? Number(big)
              : big
        } else value = readUint(view, at + 1, size)
        break
      }
      case 0x2: {
        if (low !== 2 && low !== 3) throw new BplistError('bad real size')
        within(at + 1, 1 << low)
        value = low === 2 ? view.getFloat32(at + 1) : view.getFloat64(at + 1)
        break
      }
      case 0x3: {
        if (marker !== 0x33) throw new BplistError('bad date')
        within(at + 1, 8)
        value = new PlistDate(view.getFloat64(at + 1))
        break
      }
      case 0x4: {
        const { length, start } = lengthAt(marker, at)
        within(start, length)
        value = bytes.slice(start, start + length)
        break
      }
      case 0x5: {
        const { length, start } = lengthAt(marker, at)
        within(start, length)
        // ASCII per the format; bytes above 0x7F are read as Latin-1 rather than refused.
        value = latin1(bytes, start, length)
        break
      }
      case 0x6: {
        const { length, start } = lengthAt(marker, at)
        within(start, length * 2)
        value = utf16be(bytes, start, length)
        break
      }
      case 0x8: {
        if (low > 3) throw new BplistError('bad UID size')
        within(at + 1, low + 1)
        value = new PlistUid(readUint(view, at + 1, low + 1))
        break
      }
      case 0xa: {
        const { length, start } = lengthAt(marker, at)
        const refs = refsAt(start, length)
        inProgress.add(ref)
        value = refs.map((child) => decode(child, depth + 1))
        inProgress.delete(ref)
        break
      }
      case 0xd: {
        const { length, start } = lengthAt(marker, at)
        const refs = refsAt(start, length * 2)
        inProgress.add(ref)
        const dict = Object.create(null) as Record<string, PlistValue>
        for (let index = 0; index < length; index += 1) {
          const key = decode(refs[index] ?? -1, depth + 1)
          if (typeof key !== 'string') throw new BplistError('dictionary key is not a string')
          dict[key] = decode(refs[length + index] ?? -1, depth + 1)
        }
        inProgress.delete(ref)
        value = dict
        break
      }
      default:
        // Sets (0xC) and the reserved types are not used by Safari.
        throw new BplistError(`unsupported object type ${type.toString(16)}`)
    }
    decoded.set(ref, value)
    return value
  }

  return decode(topObject, 0)
}

/** An 8-byte big-endian size from the trailer, as a safe integer. */
function readSize(view: DataView, at: number): number {
  const value = view.getBigUint64(at)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new BplistError('size out of range')
  return Number(value)
}

/** A big-endian unsigned integer of 1, 2, 4 or 8 bytes, as a safe integer. */
function readUint(view: DataView, at: number, size: number, end = view.byteLength): number {
  if (at < 0 || at + size > end) throw new BplistError('read past the end')
  switch (size) {
    case 1:
      return view.getUint8(at)
    case 2:
      return view.getUint16(at)
    case 4:
      return view.getUint32(at)
    case 8:
      return readSize(view, at)
    default:
      throw new BplistError('bad integer size')
  }
}

function latin1(bytes: Uint8Array, start: number, length: number): string {
  let text = ''
  // In slices, so a long string does not build one huge argument list.
  for (let index = start; index < start + length; index += 8192) {
    text += String.fromCharCode(...bytes.subarray(index, Math.min(index + 8192, start + length)))
  }
  return text
}

function utf16be(bytes: Uint8Array, start: number, length: number): string {
  const swapped = new Uint8Array(length * 2)
  for (let index = 0; index < length * 2; index += 2) {
    swapped[index] = bytes[start + index + 1] ?? 0
    swapped[index + 1] = bytes[start + index] ?? 0
  }
  // Lone surrogates decode to U+FFFD rather than ending up in titles.
  return new TextDecoder('utf-16le').decode(swapped)
}
