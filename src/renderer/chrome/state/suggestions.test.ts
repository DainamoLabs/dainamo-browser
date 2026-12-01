import { describe, expect, it } from 'vitest'
import type { SuggestionRowState } from '@shared/ipc/contract'
import {
  afterTyping,
  enterAction,
  fillFor,
  isDropdownOpen,
  moveSelection,
  rowHint,
  typedRowIndex,
  viewFromResult,
} from './suggestions'

const row = (kind: SuggestionRowState['kind'], fill: string): SuggestionRowState => ({
  kind,
  title: fill,
  detail: '',
  titleMatches: [],
  detailMatches: [],
  fill,
  removable: kind === 'history',
  favicon: null,
})

const completed = {
  requestId: 3,
  rows: [row('history', 'github.com/'), row('typed-search', 'git'), row('tab', 'gitlab.com/')],
  inline: 'github.com/',
}
const plain = {
  requestId: 4,
  rows: [row('typed-search', 'git'), row('history', 'github.com/x'), row('bookmark', 'g.example/')],
  inline: null,
}

describe('viewFromResult', () => {
  it('selects the completed row when the completion applies', () => {
    const view = viewFromResult(completed, 1, 'git', true)
    expect(view).toMatchObject({ inline: 'github.com/', selected: 0, current: true })
    expect(fillFor(view, 0)).toEqual({ text: 'github.com/', selection: [3, 11] })
  })

  it('falls back to the typed row when inline completion was not allowed or no longer fits', () => {
    expect(viewFromResult(completed, 1, 'git', false)).toMatchObject({ inline: null, selected: 1 })
    expect(viewFromResult(completed, 1, 'gix', true)).toMatchObject({ inline: null, selected: 1 })
    expect(viewFromResult(plain, 1, 'git', true)).toMatchObject({ inline: null, selected: 0 })
  })
})

describe('keyboard rules', () => {
  it('moves through the rows, showing each one’s text, stopping at the ends', () => {
    const view = viewFromResult(plain, 1, 'git', false)
    const down = moveSelection(view, 1)
    expect(down).toMatchObject({ selected: 1, explicit: true })
    expect(fillFor(down, 1)).toEqual({ text: 'github.com/x', selection: null })
    expect(moveSelection(moveSelection(down, 1), 1).selected).toBe(2)
    expect(moveSelection(view, -1).selected).toBe(0)
    expect(fillFor(view, 0)).toEqual({ text: 'git', selection: null })
  })

  it('keeps Enter as today’s Enter on the typed row', () => {
    expect(enterAction(null)).toEqual({ kind: 'submit' })
    expect(enterAction(viewFromResult(plain, 1, 'git', false))).toEqual({ kind: 'submit' })
    expect(enterAction(viewFromResult(completed, 1, 'git', false))).toEqual({ kind: 'submit' })
  })

  it('opens a completed or highlighted row', () => {
    expect(enterAction(viewFromResult(completed, 1, 'git', true))).toEqual({
      kind: 'open',
      index: 0,
    })
    expect(enterAction(moveSelection(viewFromResult(plain, 1, 'git', false), 1))).toEqual({
      kind: 'open',
      index: 1,
    })
  })

  it('does not open a stale completed row after typing on, unless the user picked it', () => {
    const typedOn = afterTyping(viewFromResult(completed, 1, 'git', true), 'gitx', null)
    expect(typedOn).toMatchObject({ current: false, selected: 1, inline: null })
    expect(enterAction(typedOn)).toEqual({ kind: 'submit' })
    const carried = afterTyping(viewFromResult(completed, 1, 'git', true), 'gith', 'github.com/')
    expect(carried).toMatchObject({ selected: 0, inline: 'github.com/' })
    expect(enterAction(carried)).toEqual({ kind: 'submit' })
    expect(enterAction(moveSelection(typedOn, 1))).toEqual({ kind: 'open', index: 2 })
  })

  it('finds the typed row', () => {
    expect(typedRowIndex(completed.rows)).toBe(1)
    expect(typedRowIndex([row('history', 'a')])).toBe(0)
  })
})

describe('dropdown', () => {
  it('opens only with page rows, not just what the hint already says', () => {
    expect(isDropdownOpen(null)).toBe(false)
    expect(isDropdownOpen(viewFromResult(plain, 1, 'git', false))).toBe(true)
    const onlyTyped = {
      requestId: 1,
      rows: [row('typed-url', 'a.b'), row('search', 'a.b')],
      inline: null,
    }
    expect(isDropdownOpen(viewFromResult(onlyTyped, 1, 'a.b', false))).toBe(false)
  })

  it('says "Switch to tab" for a highlighted tab row', () => {
    const view = viewFromResult(completed, 1, 'git', false)
    expect(rowHint(view)).toBeNull()
    expect(rowHint(moveSelection(view, 1))).toBe('Switch to tab')
  })
})
