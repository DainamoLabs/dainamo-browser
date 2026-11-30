import { describe, expect, it } from 'vitest'
import type { Download } from '@shared/ipc/contract'
import {
  applyDownloadEvent,
  formatBytes,
  progressOf,
  sourceLabel,
  statusText,
} from './download-text'

const base: Download = {
  id: 1,
  url: 'https://www.example.com/f.pdf',
  filename: 'f.pdf',
  mimeType: 'application/pdf',
  receivedBytes: 1536,
  totalBytes: 3 * 1024 * 1024,
  state: 'progressing',
  paused: false,
  canResume: false,
  startedAt: 1,
  endedAt: null,
  fileMissing: false,
}

describe('download text', () => {
  it.each([
    [0, '0 B'],
    [812, '812 B'],
    [1024, '1.0 KB'],
    [1536, '1.5 KB'],
    [12 * 1024, '12 KB'],
    [3.25 * 1024 * 1024, '3.3 MB'],
    [5 * 1024 ** 3, '5.0 GB'],
  ])('formats %d bytes as %s', (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected)
  })

  it('names the source host, or nothing', () => {
    expect(sourceLabel('https://www.example.com/f.pdf')).toBe('example.com')
    expect(sourceLabel('data:')).toBe('')
    expect(sourceLabel('blob:https://example.com/x')).toBe('')
  })

  it('describes each state', () => {
    expect(statusText(base)).toBe('1.5 KB of 3.0 MB')
    expect(statusText({ ...base, totalBytes: 0 })).toBe('1.5 KB')
    expect(statusText({ ...base, paused: true })).toBe('Paused — 1.5 KB of 3.0 MB')
    expect(statusText({ ...base, state: 'interrupted', canResume: true })).toBe(
      'Interrupted — 1.5 KB of 3.0 MB',
    )
    expect(statusText({ ...base, state: 'interrupted' })).toBe('Failed')
    expect(statusText({ ...base, state: 'cancelled' })).toBe('Cancelled')
    expect(statusText({ ...base, state: 'completed', receivedBytes: 2048 })).toBe('2.0 KB')
    expect(statusText({ ...base, state: 'completed', fileMissing: true })).toBe('Deleted')
  })

  it('computes progress when the size is known', () => {
    expect(progressOf({ ...base, receivedBytes: 1, totalBytes: 4 })).toBe(0.25)
    expect(progressOf({ ...base, totalBytes: 0 })).toBeNull()
  })

  it('applies pushed changes to the list', () => {
    const done: Download = { ...base, id: 2, state: 'completed' }
    const list = [base, done]
    expect(
      applyDownloadEvent(list, { kind: 'updated', download: { ...base, receivedBytes: 9 } }),
    ).toEqual([{ ...base, receivedBytes: 9 }, done])
    expect(applyDownloadEvent(list, { kind: 'updated', download: { ...base, id: 3 } })).toEqual([
      { ...base, id: 3 },
      base,
      done,
    ])
    expect(applyDownloadEvent(list, { kind: 'removed', id: 2 })).toEqual([base])
    expect(applyDownloadEvent(list, { kind: 'cleared' })).toEqual([base])
  })
})
