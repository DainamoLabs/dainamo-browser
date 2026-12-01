// Reads the file index of an asar archive, so packaging checks need no extra dependency.
// Format (https://github.com/electron/asar): a Chromium pickle holding the header size, then
// a pickle holding the header JSON: { files: { name: { files: … } | { size, unpacked? } } }.
import { open } from 'node:fs/promises'

export interface AsarFile {
  /** Path inside the archive, with `/` separators. */
  readonly path: string
  readonly size: number
  /** Stored in `app.asar.unpacked` next to the archive (asarUnpack). */
  readonly unpacked: boolean
}

interface HeaderNode {
  readonly files?: Record<string, HeaderNode>
  readonly size?: number
  readonly offset?: string
  readonly unpacked?: boolean
}

/** Parses the header JSON held in the first bytes of an archive. */
export function parseAsarHeader(head: Buffer): HeaderNode {
  if (head.length < 16) throw new Error('not an asar archive: too short')
  const stringLength = head.readUInt32LE(12)
  if (head.length < 16 + stringLength) throw new Error('not an asar archive: truncated header')
  return JSON.parse(head.subarray(16, 16 + stringLength).toString('utf8')) as HeaderNode
}

/** Every file (not directory) in the header, depth first. */
export function filesOf(header: HeaderNode, prefix = ''): AsarFile[] {
  const result: AsarFile[] = []
  for (const [name, node] of Object.entries(header.files ?? {})) {
    const path = prefix === '' ? name : `${prefix}/${name}`
    if (node.files !== undefined) result.push(...filesOf(node, path))
    else result.push({ path, size: node.size ?? 0, unpacked: node.unpacked === true })
  }
  return result
}

async function readHeader(archive: string): Promise<{ header: HeaderNode; dataStart: number }> {
  const handle = await open(archive, 'r')
  try {
    const sizePickle = Buffer.alloc(8)
    await handle.read(sizePickle, 0, 8, 0)
    const headerSize = sizePickle.readUInt32LE(4)
    const head = Buffer.alloc(8 + headerSize)
    await handle.read(head, 0, head.length, 0)
    return { header: parseAsarHeader(head), dataStart: head.length }
  } finally {
    await handle.close()
  }
}

export async function listAsar(archive: string): Promise<AsarFile[]> {
  return filesOf((await readHeader(archive)).header)
}

/** The contents of one packed (not unpacked) file in the archive. */
export async function readAsarFile(archive: string, path: string): Promise<Buffer> {
  const { header, dataStart } = await readHeader(archive)
  let node: HeaderNode | undefined = header
  for (const part of path.split('/')) node = node?.files?.[part]
  if (node?.size === undefined || node.offset === undefined || node.unpacked === true)
    throw new Error(`${path} is not a packed file in ${archive}`)
  const handle = await open(archive, 'r')
  try {
    const data = Buffer.alloc(node.size)
    await handle.read(data, 0, node.size, dataStart + Number(node.offset))
    return data
  } finally {
    await handle.close()
  }
}
