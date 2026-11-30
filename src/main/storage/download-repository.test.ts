import { describe, expect, it } from 'vitest'
import { createDownloadRepository, MAX_DOWNLOAD_RECORDS } from './download-repository'
import { openTestDatabase } from './testing'

const download = (startedAt: number, filename = 'f.pdf') => ({
  url: 'https://a.example/f.pdf',
  filename,
  path: `/downloads/${filename}`,
  mimeType: 'application/pdf',
  totalBytes: 10,
  startedAt,
})

describe('download repository', () => {
  it('adds a download in progress and finishes it', async () => {
    const repository = createDownloadRepository(openTestDatabase())
    const added = await repository.add(download(5))
    expect(added).toMatchObject({ state: 'progressing', receivedBytes: 0, endedAt: null })
    await repository.finish(added.id, {
      state: 'completed',
      path: '/downloads/f (1).pdf',
      filename: 'f (1).pdf',
      totalBytes: 10,
      receivedBytes: 10,
      endedAt: 9,
    })
    await expect(repository.get(added.id)).resolves.toMatchObject({
      state: 'completed',
      path: '/downloads/f (1).pdf',
      filename: 'f (1).pdf',
      receivedBytes: 10,
      endedAt: 9,
    })
    await expect(repository.get(999)).resolves.toBeNull()
  })

  it('lists newest first and removes only finished downloads', async () => {
    const repository = createDownloadRepository(openTestDatabase())
    const first = await repository.add(download(1, 'a'))
    const second = await repository.add(download(2, 'b'))
    const third = await repository.add(download(2, 'c'))
    await repository.finish(first.id, {
      state: 'cancelled',
      path: first.path,
      filename: 'a',
      totalBytes: 10,
      receivedBytes: 3,
      endedAt: 3,
    })
    expect((await repository.list(10)).map((d) => d.filename)).toEqual(['c', 'b', 'a'])
    expect((await repository.list(2)).map((d) => d.filename)).toEqual(['c', 'b'])

    await expect(repository.remove(second.id)).resolves.toBe(false)
    await expect(repository.remove(first.id)).resolves.toBe(true)
    await expect(repository.remove(first.id)).resolves.toBe(false)
    await expect(repository.clearFinished()).resolves.toBe(0)
    expect((await repository.list(10)).map((d) => d.id)).toEqual([third.id, second.id])
  })

  it('marks downloads cut off by a quit or crash as interrupted, and prunes old ones', async () => {
    const db = openTestDatabase()
    const repository = createDownloadRepository(db)
    const cut = await repository.add(download(MAX_DOWNLOAD_RECORDS + 10))
    const insert = db.prepare(
      "INSERT INTO downloads (url, filename, path, state, started_at) VALUES ('u', 'f', '/f', 'completed', ?)",
    )
    for (let i = 0; i < MAX_DOWNLOAD_RECORDS + 5; i += 1) insert.run(i)
    await expect(repository.recover(77)).resolves.toEqual({
      interrupted: [cut.path],
      pruned: 6,
    })
    await expect(repository.get(cut.id)).resolves.toMatchObject({
      state: 'interrupted',
      endedAt: 77,
    })
    expect(db.prepare('SELECT COUNT(*) AS n FROM downloads').get()).toEqual({
      n: MAX_DOWNLOAD_RECORDS,
    })
    expect(db.prepare('SELECT MIN(started_at) AS m FROM downloads').get()).toEqual({ m: 6 })
  })
})
