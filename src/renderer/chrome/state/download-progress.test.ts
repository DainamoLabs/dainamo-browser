import { describe, expect, it } from 'vitest'
import { downloadProgress } from './download-progress'

const summary = { active: 1, receivedBytes: 25, totalBytes: 100, indeterminate: false, started: 1 }

describe('downloadProgress', () => {
  it('is the share of bytes received across active downloads', () => {
    expect(downloadProgress(summary)).toBe(0.25)
    expect(downloadProgress({ ...summary, receivedBytes: 150 })).toBe(1)
  })

  it('is unknown when nothing is active or a size is unknown', () => {
    expect(downloadProgress({ ...summary, active: 0 })).toBeNull()
    expect(downloadProgress({ ...summary, indeterminate: true })).toBeNull()
    expect(downloadProgress({ ...summary, totalBytes: 0 })).toBeNull()
  })
})
