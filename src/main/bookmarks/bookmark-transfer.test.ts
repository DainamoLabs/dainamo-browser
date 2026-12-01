import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_IMPORT_BYTES, MAX_IMPORT_ITEMS } from '@shared/bookmarks'
import { createBookmarkService } from '../services/bookmarks'
import { createBookmarkRepository } from '../storage/bookmark-repository'
import { openTestDatabase, testLogger } from '../storage/testing'
import { createBookmarkTransfer, isoDate, writeFileAtomic } from './bookmark-transfer'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dainamo-transfer-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const setup = async (paths: {
  open?: string | null
  save?: string | null
  chrome?: string | null
}) => {
  const log = testLogger()
  const bookmarks = await createBookmarkService(createBookmarkRepository(openTestDatabase()), log)
  const transfer = createBookmarkTransfer({
    bookmarks,
    chooseImportFile: vi.fn(() => Promise.resolve(paths.open)),
    chooseExportPath: vi.fn(() => Promise.resolve(paths.save)),
    chromeUserDataDir: () => paths.chrome ?? null,
    now: () => new Date(2026, 10, 30, 12),
    log,
  })
  return { bookmarks, transfer }
}

const NETSCAPE = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>Work</H3>
  <DL><p>
    <DT><A HREF="https://work.example/">Work &amp; play</A>
    <DT><A HREF="javascript:alert(1)">Evil</A>
  </DL><p>
  <DT><A HREF="https://a.example/" ICON="data:image/png;base64,AAAA">A</A>
</DL><p>`

describe('bookmark transfer', () => {
  it('dates folders and files in local time', () => {
    expect(isoDate(new Date(2026, 0, 5))).toBe('2026-01-05')
  })

  it('imports a bookmark file into a new folder on the bar', async () => {
    const file = join(dir, 'in.html')
    await writeFile(file, NETSCAPE)
    const { bookmarks, transfer } = await setup({ open: file })
    const outcome = await transfer.importHtml(1)
    expect(outcome).toMatchObject({
      outcome: 'imported',
      title: 'Imported (2026-11-30)',
      bookmarks: 2,
      folders: 1,
      skipped: 1,
      truncated: false,
    })
    const bar = await bookmarks.children(bookmarks.roots.bar)
    expect(bar.map((node) => node.title)).toEqual(['Imported (2026-11-30)'])
    const imported = await bookmarks.children(bar[0]?.id ?? 0)
    expect(imported.map((node) => [node.kind, node.title])).toEqual([
      ['folder', 'Work'],
      ['url', 'A'],
    ])
    const work = await bookmarks.children(imported[0]?.id ?? 0)
    expect(work.map((node) => node.url)).toEqual(['https://work.example/'])
  })

  it('reports cancelled, too large and empty imports without changing anything', async () => {
    await expect((await setup({ open: null })).transfer.importHtml(1)).resolves.toEqual({
      outcome: 'cancelled',
    })
    const big = join(dir, 'big.html')
    await writeFile(big, Buffer.alloc(MAX_IMPORT_BYTES + 1, 0x20))
    await expect((await setup({ open: big })).transfer.importHtml(1)).resolves.toEqual({
      outcome: 'too-large',
    })
    const empty = join(dir, 'empty.html')
    await writeFile(empty, '<DL><p><DT><A HREF="file:///etc/passwd">x</A></DL>')
    const { bookmarks, transfer } = await setup({ open: empty })
    await expect(transfer.importHtml(1)).resolves.toEqual({ outcome: 'empty' })
    await expect(bookmarks.count()).resolves.toBe(0)
  })

  it('imports the largest allowed file quickly, and stops at the item limit (D-056)', async () => {
    // Imports run on the main process: the limits bound how long it stalls.
    const row = (index: number) =>
      `<DT><A HREF="https://e${String(index)}.example/">${'t'.repeat(300)}</A>\n`
    const rows: string[] = []
    let size = 0
    for (let index = 0; size < MAX_IMPORT_BYTES - 1024; index += 1) {
      const next = row(index)
      rows.push(next)
      size += next.length
    }
    expect(rows.length).toBeGreaterThan(MAX_IMPORT_ITEMS)
    const file = join(dir, 'largest.html')
    await writeFile(file, `<DL><p>\n${rows.join('')}</DL>`)
    const { bookmarks, transfer } = await setup({ open: file })
    const started = performance.now()
    await expect(transfer.importHtml(1)).resolves.toMatchObject({
      outcome: 'imported',
      bookmarks: MAX_IMPORT_ITEMS,
      truncated: true,
    })
    expect(performance.now() - started).toBeLessThan(1500)
    await expect(bookmarks.count()).resolves.toBe(MAX_IMPORT_ITEMS + 1)
  })

  it('exports every bookmark atomically and round-trips', async () => {
    const file = join(dir, 'in.html')
    await writeFile(file, NETSCAPE)
    const out = join(dir, 'out.html')
    const { transfer } = await setup({ open: file, save: out })
    await transfer.importHtml(1)
    await expect(transfer.exportHtml(1)).resolves.toEqual({ outcome: 'exported', bookmarks: 2 })
    const written = await readFile(out, 'utf8')
    expect(written).toContain('Work &amp; play')
    expect(written).not.toContain('javascript:')
    // No temporary files are left behind.
    expect(await readdir(dir)).toEqual(['in.html', 'out.html'])

    const again = await setup({ open: out })
    await expect(again.transfer.importHtml(1)).resolves.toMatchObject({
      outcome: 'imported',
      bookmarks: 2,
    })
  })

  it('reports a cancelled export', async () => {
    await expect((await setup({ save: null })).transfer.exportHtml(1)).resolves.toEqual({
      outcome: 'cancelled',
      bookmarks: 0,
    })
  })

  it('replaces files atomically and cleans up after a failed write', async () => {
    const target = join(dir, 'x.html')
    await writeFileAtomic(target, 'one')
    await writeFileAtomic(target, 'two')
    expect(await readFile(target, 'utf8')).toBe('two')
    await expect(writeFileAtomic(join(dir, 'missing', 'x.html'), 'three')).rejects.toThrow()
    expect(await readdir(dir)).toEqual(['x.html'])
  })

  it("imports only a listed Chrome profile's bookmarks", async () => {
    const chrome = join(dir, 'Chrome')
    await mkdir(join(chrome, 'Default'), { recursive: true })
    await writeFile(
      join(chrome, 'Local State'),
      JSON.stringify({ profile: { info_cache: { Default: { name: 'Person 1' } } } }),
    )
    await writeFile(
      join(chrome, 'Default', 'Bookmarks'),
      JSON.stringify({
        roots: {
          bookmark_bar: {
            type: 'folder',
            name: 'Bookmarks bar',
            children: [{ type: 'url', name: 'C', url: 'https://c.example/' }],
          },
          other: { type: 'folder', name: 'Other bookmarks', children: [] },
        },
      }),
    )
    const { bookmarks, transfer } = await setup({ chrome })
    await expect(transfer.listChromeProfiles()).resolves.toEqual([
      { id: 'Default', name: 'Person 1' },
    ])
    for (const profile of ['../Default', 'Profile 9', 'Default/../../etc']) {
      await expect(transfer.importChrome(profile)).resolves.toEqual({ outcome: 'not-found' })
    }
    await expect(transfer.importChrome('Default')).resolves.toMatchObject({
      outcome: 'imported',
      title: 'Imported from Chrome (2026-11-30)',
      bookmarks: 1,
    })
    await expect(bookmarks.count()).resolves.toBe(3)
  })

  it('finds no Chrome profiles without Chrome', async () => {
    const { transfer } = await setup({ chrome: null })
    await expect(transfer.listChromeProfiles()).resolves.toEqual([])
    await expect(transfer.importChrome('Default')).resolves.toEqual({ outcome: 'not-found' })
  })
})
