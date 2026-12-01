import { describe, expect, it } from 'vitest'
import { filesOf, parseAsarHeader } from './asar'

/** Builds the first bytes of an archive the way @electron/asar writes them. */
function archiveHead(header: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(header), 'utf8')
  const padded = Math.ceil(json.length / 4) * 4
  const head = Buffer.alloc(16 + padded)
  head.writeUInt32LE(4, 0)
  head.writeUInt32LE(8 + padded, 4)
  head.writeUInt32LE(4 + padded, 8)
  head.writeUInt32LE(json.length, 12)
  json.copy(head, 16)
  return head
}

describe('asar index', () => {
  it('lists nested files with their unpacked flag', () => {
    const header = {
      files: {
        'package.json': { size: 10, offset: '0' },
        out: { files: { main: { files: { 'index.js': { size: 5, offset: '10' } } } } },
        node_modules: {
          files: {
            'sqlite-vec-darwin-arm64': { files: { 'vec0.dylib': { size: 7, unpacked: true } } },
          },
        },
      },
    }
    expect(filesOf(parseAsarHeader(archiveHead(header)))).toEqual([
      { path: 'package.json', size: 10, unpacked: false },
      { path: 'out/main/index.js', size: 5, unpacked: false },
      { path: 'node_modules/sqlite-vec-darwin-arm64/vec0.dylib', size: 7, unpacked: true },
    ])
  })

  it('rejects data that is not an archive', () => {
    expect(() => parseAsarHeader(Buffer.alloc(8))).toThrow('too short')
    const head = archiveHead({ files: {} })
    head.writeUInt32LE(9999, 12)
    expect(() => parseAsarHeader(head)).toThrow('truncated')
  })
})
