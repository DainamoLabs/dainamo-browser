import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  FALLBACK_FILENAME,
  MAX_FILENAME_BYTES,
  numberedName,
  PARTIAL_SUFFIX,
  sanitizeFilename,
  uniquePath,
} from './filename'

describe('sanitizeFilename', () => {
  it.each([
    ['report.pdf', 'report.pdf'],
    ['../../evil.sh', 'evil.sh'],
    ['..\\..\\Windows\\System32\\evil.dll', 'evil.dll'],
    ['/etc/passwd', 'passwd'],
    ['_.._evil.sh', '_.._evil.sh'],
    ['.bashrc', 'bashrc'],
    ['...', FALLBACK_FILENAME],
    ['..', FALLBACK_FILENAME],
    ['', FALLBACK_FILENAME],
    ['   ', FALLBACK_FILENAME],
    ['dir/', FALLBACK_FILENAME],
    ['name. . .', 'name'],
    ['a\u0000b\u0007c\nd.txt', 'abcd.txt'],
    // Right-to-left override disguising an executable as a PDF.
    ['invoice\u202efdp.exe', 'invoicefdp.exe'],
    ['zero\u200bwidth.txt', 'zerowidth.txt'],
    ['arabic\u061cmark\u180e.txt', 'arabicmark.txt'],
    ['line\u2028para\u2029join\u2060\u2064.txt', 'lineparajoin.txt'],
    ['what?<is>"this"|*.txt', 'what__is__this___.txt'],
    ['C:evil.txt', 'C_evil.txt'],
    ['CON', '_CON'],
    ['con.txt', '_con.txt'],
    ['con .txt', '_con .txt'],
    ['NUL. .tar', '_NUL. .tar'],
    ['aux  ', '_aux'],
    ['conference.txt', 'conference.txt'],
    ['LPT1.tar.gz', '_LPT1.tar.gz'],
    ['console.txt', 'console.txt'],
    ['résumé.pdf', 'résumé.pdf'],
  ])('%j → %j', (input, expected) => {
    expect(sanitizeFilename(input)).toBe(expected)
  })

  it('cuts long names to the byte limit, keeping the extension and whole characters', () => {
    const long = sanitizeFilename(`${'a'.repeat(400)}.pdf`)
    expect(long.endsWith('.pdf')).toBe(true)
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(MAX_FILENAME_BYTES)

    const emoji = sanitizeFilename(`${'😀'.repeat(100)}.txt`)
    expect(emoji.endsWith('.txt')).toBe(true)
    expect(Buffer.byteLength(emoji)).toBeLessThanOrEqual(MAX_FILENAME_BYTES)
    expect(emoji).not.toContain('�')
  })
})

describe('numberedName', () => {
  it.each([
    ['report.pdf', 1, 'report (1).pdf'],
    ['archive.tar.gz', 2, 'archive (2).tar.gz'],
    ['README', 3, 'README (3)'],
    ['a.b.c', 1, 'a.b (1).c'],
  ])('%s #%d → %s', (name, n, expected) => {
    expect(numberedName(name, n)).toBe(expected)
  })
})

describe('uniquePath', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dainamo-unique-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('uses the name when it is free', () => {
    expect(uniquePath(dir, 'file.pdf')).toBe(join(dir, 'file.pdf'))
  })

  it('never returns an existing file, a partial download or a reserved path', async () => {
    await writeFile(join(dir, 'file.pdf'), 'x')
    await writeFile(join(dir, `file (1).pdf${PARTIAL_SUFFIX}`), 'x')
    const reserved = new Set([join(dir, 'file (2).pdf')])
    expect(uniquePath(dir, 'file.pdf', reserved)).toBe(join(dir, 'file (3).pdf'))
  })
})
