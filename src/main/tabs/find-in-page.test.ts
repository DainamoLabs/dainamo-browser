import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FindState } from '@shared/ipc/contract'
import { MAX_FIND_QUERY_LENGTH } from '@shared/find'
import { FindInPage, type FindTarget } from './find-in-page'

let nextId: number
let target: { findInPage: ReturnType<typeof vi.fn>; stopFindInPage: ReturnType<typeof vi.fn> }
let states: (FindState | null)[]
let find: FindInPage

beforeEach(() => {
  // Electron numbers requests per webContents from 0.
  nextId = 0
  target = {
    findInPage: vi.fn(() => nextId++),
    stopFindInPage: vi.fn(),
  }
  states = []
  find = new FindInPage({
    target: target as unknown as FindTarget,
    onChange: (state) => states.push(state),
  })
})

const result = (requestId: number, activeMatchOrdinal: number, matches: number, final = true) => {
  find.onResult({ requestId, activeMatchOrdinal, matches, finalUpdate: final })
}

describe('FindInPage', () => {
  it('opens empty and searches as the query changes, with follow-up requests', () => {
    find.openBar()
    expect(find.state).toEqual({ query: '', activeMatch: 0, matches: 0, status: 'idle' })
    expect(target.findInPage).not.toHaveBeenCalled()

    find.setQuery('ap')
    expect(target.findInPage).toHaveBeenLastCalledWith('ap', { findNext: false, forward: true })
    expect(find.state?.status).toBe('searching')
    result(0, 1, 5)
    expect(find.state).toEqual({ query: 'ap', activeMatch: 1, matches: 5, status: 'done' })

    find.setQuery('app')
    result(1, 1, 4)
    expect(find.state).toEqual({ query: 'app', activeMatch: 1, matches: 4, status: 'done' })
  })

  it('moves between matches with follow-up requests in either direction', () => {
    find.openBar()
    find.setQuery('apple')
    result(0, 1, 4)
    find.step('next')
    expect(target.findInPage).toHaveBeenLastCalledWith('apple', { findNext: false, forward: true })
    result(1, 2, 4)
    find.step('previous')
    expect(target.findInPage).toHaveBeenLastCalledWith('apple', {
      findNext: false,
      forward: false,
    })
    result(2, 1, 4)
    expect(find.state).toMatchObject({ activeMatch: 1, matches: 4, status: 'done' })
  })

  it('does not resend an unchanged query (a follow-up would move to the next match)', () => {
    find.openBar()
    find.setQuery('apple')
    find.setQuery('apple')
    expect(target.findInPage).toHaveBeenCalledTimes(1)
  })

  it('ignores stale results: older requests, after closing, after a new document', () => {
    find.openBar()
    find.setQuery('a')
    find.setQuery('ap')
    // The answer to "a" arrives after "ap" was sent.
    result(0, 1, 8)
    expect(find.state).toMatchObject({ query: 'ap', status: 'searching', matches: 0 })
    result(1, 1, 5)
    expect(find.state).toMatchObject({ query: 'ap', activeMatch: 1, matches: 5 })

    find.onNewDocument()
    expect(find.state).toEqual({ query: 'ap', activeMatch: 0, matches: 0, status: 'idle' })
    // Chromium re-runs a session on the new page under the old request id.
    result(1, 1, 2)
    expect(find.state).toEqual({ query: 'ap', activeMatch: 0, matches: 0, status: 'idle' })

    find.step('next')
    find.close()
    result(2, 1, 2)
    expect(find.state).toBeNull()
    expect(states.at(-1)).toBeNull()
  })

  it('shows no results for a query that does not match', () => {
    find.openBar()
    find.setQuery('zzz')
    result(0, 0, 0)
    expect(find.state).toEqual({ query: 'zzz', activeMatch: 0, matches: 0, status: 'done' })
  })

  it('keeps the count of a non-final update and settles on the final one', () => {
    find.openBar()
    find.setQuery('a')
    result(0, 0, 3, false)
    expect(find.state).toMatchObject({ matches: 3, activeMatch: 0, status: 'searching' })
    result(0, 2, 8, true)
    expect(find.state).toMatchObject({ matches: 8, activeMatch: 2, status: 'done' })
    // A late 0/0 for the same request (Electron sends one ahead of the first real result
    // in a fresh page) followed by the real one: the newest wins.
    result(0, 0, 0)
    result(0, 1, 8)
    expect(find.state).toMatchObject({ matches: 8, activeMatch: 1, status: 'done' })
  })

  it('clears the results and highlights when the query is emptied', () => {
    find.openBar()
    find.setQuery('a')
    result(0, 1, 8)
    find.setQuery('')
    expect(target.stopFindInPage).toHaveBeenLastCalledWith('clearSelection')
    expect(find.state).toEqual({ query: '', activeMatch: 0, matches: 0, status: 'idle' })
  })

  it('keeps the selection on close and searches the kept query again on reopen', () => {
    find.openBar()
    find.setQuery('apple')
    result(0, 3, 4)
    find.close()
    expect(target.stopFindInPage).toHaveBeenLastCalledWith('keepSelection')
    expect(find.state).toBeNull()
    expect(find.isOpen).toBe(false)

    find.openBar()
    expect(target.findInPage).toHaveBeenLastCalledWith('apple', { findNext: false, forward: true })
    expect(find.state).toMatchObject({ query: 'apple', status: 'searching' })
  })

  it('does not stop a session that never started', () => {
    find.openBar()
    find.close()
    find.openBar()
    find.onNewDocument()
    expect(target.stopFindInPage).not.toHaveBeenCalled()
  })

  it('opens the bar on next/previous when it is closed', () => {
    find.step('next')
    expect(find.state).toEqual({ query: '', activeMatch: 0, matches: 0, status: 'idle' })
    expect(target.findInPage).not.toHaveBeenCalled()
  })

  it('searches again after a new document when the user steps', () => {
    find.openBar()
    find.setQuery('apple')
    result(0, 2, 4)
    find.onNewDocument()
    expect(target.stopFindInPage).toHaveBeenLastCalledWith('clearSelection')
    find.step('next')
    expect(target.findInPage).toHaveBeenLastCalledWith('apple', { findNext: false, forward: true })
    result(1, 1, 2)
    expect(find.state).toMatchObject({ activeMatch: 1, matches: 2, status: 'done' })
  })

  it('closes when the page is gone and ignores its pending result', () => {
    find.openBar()
    find.setQuery('apple')
    find.onPageGone()
    result(0, 1, 4)
    expect(find.state).toBeNull()
  })

  it('ignores queries while closed and bounds their length', () => {
    find.setQuery('ignored')
    expect(target.findInPage).not.toHaveBeenCalled()
    find.openBar()
    find.setQuery('x'.repeat(MAX_FIND_QUERY_LENGTH + 50))
    expect(find.state?.query).toHaveLength(MAX_FIND_QUERY_LENGTH)
  })

  it('reports each change once', () => {
    find.openBar()
    find.openBar()
    find.setQuery('a')
    result(0, 1, 2)
    result(0, 1, 2)
    expect(states).toEqual([
      { query: '', activeMatch: 0, matches: 0, status: 'idle' },
      { query: 'a', activeMatch: 0, matches: 0, status: 'searching' },
      { query: 'a', activeMatch: 1, matches: 2, status: 'done' },
    ])
  })
})
