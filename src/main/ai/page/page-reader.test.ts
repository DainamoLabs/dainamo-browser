import { describe, expect, it, vi } from 'vitest'
import { testLogger } from '../../storage/testing'
import { readPageText, type ReadableTab } from './page-reader'
import { PAGE_TEXT_WORLD_ID, READ_PAGE_TEXT_SCRIPT } from './page-text-script'

function tab(overrides: Partial<ReadableTab> = {}): ReadableTab {
  const base = { tabId: 3, contentsId: 30, document: 2, url: 'https://e.test/story' }
  return {
    ...base,
    title: 'Story',
    failed: false,
    run: () =>
      Promise.resolve({ kind: 'text', text: 'Body text', truncated: false, url: base.url }),
    current: () => base,
    ...overrides,
  }
}

describe('reading a page (D-120)', () => {
  it('runs the fixed script and returns a bounded attachment', async () => {
    const run = vi.fn(() =>
      Promise.resolve({ kind: 'text', text: ' Body\u202e text ', truncated: true, url: 'x' }),
    )
    const current = tab({
      run,
      current: () => ({ contentsId: 30, document: 2, url: 'https://e.test/story#c' }),
    })
    // The answer's URL must be the page's.
    expect(await readPageText(current, testLogger())).toEqual({
      kind: 'unsupported',
      reason: 'unavailable',
    })
    run.mockResolvedValueOnce({
      kind: 'text',
      text: ' Body\u202e text ',
      truncated: true,
      url: 'https://e.test/story#c',
    })
    expect(await readPageText(current, testLogger())).toEqual({
      kind: 'read',
      attachment: {
        kind: 'page',
        tabId: 3,
        contentsId: 30,
        document: 2,
        url: 'https://e.test/story',
        title: 'Story',
        text: 'Body text',
        truncated: true,
      },
    })
    expect(run).toHaveBeenCalledWith(READ_PAGE_TEXT_SCRIPT)
    expect(PAGE_TEXT_WORLD_ID).toBe(1120)
  })

  it('does not run on pages it must not read', async () => {
    const run = vi.fn()
    for (const [url, failed, reason] of [
      ['dainamo://settings/', false, 'internal'],
      ['https://e.test/', true, 'error'],
      ['file:///Users/me/notes.txt', false, 'unsupported'],
    ] as const) {
      expect(await readPageText(tab({ url, failed, run }), testLogger())).toEqual({
        kind: 'unsupported',
        reason,
      })
    }
    expect(run).not.toHaveBeenCalled()
  })

  it('answers pdf, empty, malformed, failing and navigated reads', async () => {
    const log = testLogger()
    const read = (overrides: Partial<ReadableTab>) => readPageText(tab(overrides), log)
    expect(await read({ run: () => Promise.resolve({ kind: 'pdf' }) })).toEqual({
      kind: 'unsupported',
      reason: 'pdf',
    })
    expect(await read({ run: () => Promise.resolve({ kind: 'editable' }) })).toEqual({
      kind: 'unsupported',
      reason: 'editable',
    })
    expect(
      await read({
        run: () =>
          Promise.resolve({
            kind: 'text',
            text: ' \n ',
            truncated: false,
            url: 'https://e.test/story',
          }),
      }),
    ).toEqual({ kind: 'unsupported', reason: 'empty' })
    expect(await read({ run: () => Promise.resolve('<html>') })).toEqual({
      kind: 'unsupported',
      reason: 'unavailable',
    })
    expect(await read({ run: () => Promise.reject(new Error('frame gone')) })).toEqual({
      kind: 'unsupported',
      reason: 'unavailable',
    })
    // The tab navigated while the script ran.
    expect(
      await read({ current: () => ({ contentsId: 30, document: 3, url: 'https://e.test/story' }) }),
    ).toEqual({ kind: 'unsupported', reason: 'unavailable' })
    expect(await read({ current: () => undefined })).toEqual({
      kind: 'unsupported',
      reason: 'unavailable',
    })
  })

  it('gives up on a page that does not answer in time', async () => {
    vi.useFakeTimers()
    try {
      const pending = readPageText(
        tab({ run: () => new Promise(() => undefined) }),
        testLogger(),
        50,
      )
      await vi.advanceTimersByTimeAsync(60)
      expect(await pending).toEqual({ kind: 'unsupported', reason: 'unavailable' })
    } finally {
      vi.useRealTimers()
    }
  })
})
