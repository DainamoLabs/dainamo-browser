import { describe, expect, it } from 'vitest'
import { createMemoryDownloadRepository } from './memory-download-repository'

const download = (url: string, startedAt: number) => ({
  url,
  filename: 'file.bin',
  path: '/tmp/file.bin',
  mimeType: 'application/octet-stream',
  totalBytes: 10.7,
  startedAt,
})

describe('createMemoryDownloadRepository', () => {
  it('lists downloads newest first and finishes them', async () => {
    const repository = createMemoryDownloadRepository()
    const first = await repository.add(download('https://a.test/1', 1))
    const second = await repository.add(download('https://a.test/2', 2))
    expect(first.state).toBe('progressing')
    expect(first.totalBytes).toBe(10)
    expect((await repository.list(10)).map((row) => row.id)).toEqual([second.id, first.id])
    expect(await repository.list(1)).toHaveLength(1)

    await repository.finish(first.id, {
      state: 'completed',
      path: '/tmp/final.bin',
      filename: 'final.bin',
      totalBytes: 10,
      receivedBytes: 10,
      endedAt: 5,
    })
    expect(await repository.get(first.id)).toMatchObject({
      state: 'completed',
      path: '/tmp/final.bin',
      receivedBytes: 10,
      endedAt: 5,
    })
  })

  it('removes and clears only finished downloads', async () => {
    const repository = createMemoryDownloadRepository()
    const running = await repository.add(download('https://a.test/1', 1))
    const done = await repository.add(download('https://a.test/2', 2))
    await repository.finish(done.id, {
      state: 'cancelled',
      path: '',
      filename: 'file.bin',
      totalBytes: 0,
      receivedBytes: 0,
      endedAt: 3,
    })
    expect(await repository.remove(running.id)).toBe(false)
    expect(await repository.remove(404)).toBe(false)
    expect(await repository.clearFinished()).toBe(1)
    expect((await repository.list(10)).map((row) => row.id)).toEqual([running.id])
    expect(await repository.recover(9)).toEqual({ interrupted: [], pruned: 0 })
  })
})
