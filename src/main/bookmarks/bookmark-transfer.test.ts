import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isoDate } from '@shared/import'
import { createBookmarkService } from '../services/bookmarks'
import { createBookmarkRepository } from '../storage/bookmark-repository'
import { openTestDatabase, testLogger } from '../storage/testing'
import { createBookmarkTransfer, writeFileAtomic } from './bookmark-transfer'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dainamo-transfer-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const setup = async (paths: { save?: string | null }) => {
  const log = testLogger()
  const bookmarks = await createBookmarkService(createBookmarkRepository(openTestDatabase()), log)
  const transfer = createBookmarkTransfer({
    bookmarks,
    chooseExportPath: vi.fn(() => Promise.resolve(paths.save)),
    now: () => new Date(2026, 10, 30, 12),
    log,
  })
  return { bookmarks, transfer }
}

describe('bookmark transfer', () => {
  it('dates folders and files in local time', () => {
    expect(isoDate(new Date(2026, 0, 5))).toBe('2026-01-05')
  })

  it('exports every bookmark atomically', async () => {
    const out = join(dir, 'out.html')
    const { bookmarks, transfer } = await setup({ save: out })
    const work = await bookmarks.createFolder(bookmarks.roots.bar, 'Work')
    await bookmarks.addBookmark(work.id, 'https://work.example/', 'Work & play')
    await bookmarks.addBookmark(bookmarks.roots.other, 'https://a.example/', 'A')
    await expect(transfer.exportHtml(1)).resolves.toEqual({ outcome: 'exported', bookmarks: 2 })
    const written = await readFile(out, 'utf8')
    expect(written).toContain('Work &amp; play')
    expect(written).toContain('HREF="https://a.example/"')
    // No temporary files are left behind.
    expect(await readdir(dir)).toEqual(['out.html'])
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
})
