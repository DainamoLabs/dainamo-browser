/**
 * Test-only: writes binary property lists, to make Safari fixtures for unit and e2e tests.
 * Never import from app code.
 */

/** One object of the file, children given by object index (so tests can share or loop). */
export type RawPlistObject =
  | { readonly kind: 'null' | 'true' | 'false' }
  | { readonly kind: 'int'; readonly value: number }
  | { readonly kind: 'real'; readonly value: number }
  | { readonly kind: 'date'; readonly value: number }
  | { readonly kind: 'data'; readonly value: Uint8Array }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'array'; readonly items: readonly number[] }
  | { readonly kind: 'dict'; readonly keys: readonly number[]; readonly values: readonly number[] }

/** A JS value written as a plist: objects become dictionaries, arrays arrays. */
export type PlistInput =
  null | boolean | number | string | Uint8Array | readonly PlistInput[] | PlistInputDict

/** A dictionary to encode. */
export interface PlistInputDict {
  readonly [key: string]: PlistInput
}

const sizeFor = (max: number) => (max < 0x100 ? 1 : max < 0x10000 ? 2 : max < 0x100000000 ? 4 : 8)

function writeUint(out: number[], value: number, size: number): void {
  for (let shift = size - 1; shift >= 0; shift -= 1) {
    out.push(Math.floor(value / 2 ** (shift * 8)) & 0xff)
  }
}

function marker(out: number[], type: number, length: number): void {
  if (length < 15) {
    out.push((type << 4) | length)
    return
  }
  out.push((type << 4) | 0x0f)
  const size = sizeFor(length)
  out.push(0x10 | Math.log2(size))
  writeUint(out, length, size)
}

/** Writes objects (index 0 first) with `top` as the root. */
export function buildBplist(objects: readonly RawPlistObject[], top = 0): Uint8Array {
  const refSize = sizeFor(objects.length)
  const out: number[] = Array.from(new TextEncoder().encode('bplist00'))
  const offsets: number[] = []
  const refs = (list: readonly number[]) => {
    for (const ref of list) writeUint(out, ref, refSize)
  }
  for (const object of objects) {
    offsets.push(out.length)
    switch (object.kind) {
      case 'null':
        out.push(0x00)
        break
      case 'false':
        out.push(0x08)
        break
      case 'true':
        out.push(0x09)
        break
      case 'int': {
        out.push(0x13)
        const view = new DataView(new ArrayBuffer(8))
        view.setBigInt64(0, BigInt(object.value))
        out.push(...new Uint8Array(view.buffer))
        break
      }
      case 'real':
      case 'date': {
        out.push(object.kind === 'real' ? 0x23 : 0x33)
        const view = new DataView(new ArrayBuffer(8))
        view.setFloat64(0, object.value)
        out.push(...new Uint8Array(view.buffer))
        break
      }
      case 'data':
        marker(out, 0x4, object.value.length)
        out.push(...object.value)
        break
      case 'string': {
        // eslint-disable-next-line no-control-regex -- the ASCII range
        const ascii = /^[\x00-\x7f]*$/.test(object.value)
        if (ascii) {
          marker(out, 0x5, object.value.length)
          for (const char of object.value) out.push(char.charCodeAt(0))
        } else {
          marker(out, 0x6, object.value.length)
          for (let index = 0; index < object.value.length; index += 1) {
            const unit = object.value.charCodeAt(index)
            out.push(unit >> 8, unit & 0xff)
          }
        }
        break
      }
      case 'array':
        marker(out, 0xa, object.items.length)
        refs(object.items)
        break
      case 'dict':
        marker(out, 0xd, object.keys.length)
        refs(object.keys)
        refs(object.values)
        break
    }
  }
  const tableOffset = out.length
  const offsetSize = sizeFor(tableOffset)
  for (const offset of offsets) writeUint(out, offset, offsetSize)
  out.push(0, 0, 0, 0, 0, 0, offsetSize, refSize)
  writeUint(out, objects.length, 8)
  writeUint(out, top, 8)
  writeUint(out, tableOffset, 8)
  return Uint8Array.from(out)
}

/** Writes a JS value as a binary plist (every value its own object). */
export function encodeBplist(value: PlistInput): Uint8Array {
  const objects: RawPlistObject[] = []
  const add = (input: PlistInput): number => {
    const index = objects.length
    if (input === null) objects.push({ kind: 'null' })
    else if (input === true) objects.push({ kind: 'true' })
    else if (input === false) objects.push({ kind: 'false' })
    else if (typeof input === 'number') {
      objects.push(
        Number.isInteger(input) ? { kind: 'int', value: input } : { kind: 'real', value: input },
      )
    } else if (typeof input === 'string') objects.push({ kind: 'string', value: input })
    else if (input instanceof Uint8Array) objects.push({ kind: 'data', value: input })
    else if (Array.isArray(input)) {
      objects.push({ kind: 'array', items: [] })
      const items = (input as readonly PlistInput[]).map(add)
      objects[index] = { kind: 'array', items }
    } else {
      objects.push({ kind: 'dict', keys: [], values: [] })
      const entries = Object.entries(input as PlistInputDict)
      const keys = entries.map(([key]) => add(key))
      const values = entries.map(([, item]) => add(item))
      objects[index] = { kind: 'dict', keys, values }
    }
    return index
  }
  add(value)
  return buildBplist(objects, 0)
}

/** A Safari bookmark (`WebBookmarkTypeLeaf`). */
export function safariLeaf(url: string, title: string): PlistInput {
  return { WebBookmarkType: 'WebBookmarkTypeLeaf', URLString: url, URIDictionary: { title } }
}

/** A Safari folder (`WebBookmarkTypeList`). */
export function safariFolder(title: string, children: readonly PlistInput[]): PlistInput {
  return { WebBookmarkType: 'WebBookmarkTypeList', Title: title, Children: children }
}
