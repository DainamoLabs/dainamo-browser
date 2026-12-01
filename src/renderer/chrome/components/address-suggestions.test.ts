import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SuggestionRowState, SuggestionsResult } from '@shared/ipc/contract'

// The browser UI's preload bridge, faked: each query waits until the test answers it.
const pending = new Map<number, (result: SuggestionsResult) => void>()
const fakeBridge = vi.hoisted(() => ({
  suggestions: {
    query: vi.fn(),
    showOverlay: vi.fn(() => Promise.resolve()),
    hideOverlay: vi.fn(() => Promise.resolve()),
  },
}))
vi.mock('../bridge', () => ({ bridge: fakeBridge }))

const { closeSuggestions, highlight, requestSuggestions } = await import('./address-suggestions')
const { moveSelection, setSuggestionView, useSuggestionView } = await import('../state/suggestions')
const { useAddressDrafts } = await import('../state/address-drafts')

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

const answer = (requestId: number, typed: string) => {
  const resolve = pending.get(requestId)
  if (resolve === undefined) throw new Error(`no request ${requestId}`)
  resolve({
    requestId,
    rows: [row('typed-search', typed), row('history', `${typed}.example/`)],
    inline: null,
  })
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const lastRequestId = () => {
  const calls = fakeBridge.suggestions.query.mock.calls as unknown as [number][]
  const last = calls[calls.length - 1]
  if (last === undefined) throw new Error('no query')
  return last[0]
}

beforeEach(() => {
  pending.clear()
  fakeBridge.suggestions.query.mockReset()
  fakeBridge.suggestions.query.mockImplementation(
    (requestId: number) =>
      new Promise<SuggestionsResult>((resolve) => {
        pending.set(requestId, resolve)
      }),
  )
  closeSuggestions()
  setSuggestionView(null)
})

describe('requestSuggestions', () => {
  it('applies only the answer to the latest request, whatever order they arrive in', async () => {
    requestSuggestions(1, 'g', false, null)
    const first = lastRequestId()
    requestSuggestions(1, 'gi', false, null)
    const second = lastRequestId()
    expect(second).toBeGreaterThan(first)

    answer(second, 'gi')
    await settle()
    expect(useSuggestionView.getState().view?.typed).toBe('gi')
    answer(first, 'g')
    await settle()
    expect(useSuggestionView.getState().view).toMatchObject({ typed: 'gi', requestId: second })
  })

  it('drops pending answers once the user highlights a row or closes the dropdown', async () => {
    requestSuggestions(1, 'a', false, null)
    answer(lastRequestId(), 'a')
    await settle()
    const view = useSuggestionView.getState().view
    if (view === null) throw new Error('no view')

    requestSuggestions(1, 'ab', false, null)
    const late = lastRequestId()
    highlight(moveSelection(view, 1), null)
    answer(late, 'ab')
    await settle()
    expect(useSuggestionView.getState().view).toMatchObject({ typed: 'a', selected: 1 })
    expect(useAddressDrafts.getState().drafts.get(1)?.text).toBe('a.example/')

    requestSuggestions(1, 'abc', false, null)
    const closed = lastRequestId()
    closeSuggestions()
    answer(closed, 'abc')
    await settle()
    expect(useSuggestionView.getState().view).toBeNull()
  })

  it('completes inline only if the caret is still where it was when the answer arrives', async () => {
    const completion = (requestId: number): SuggestionsResult => ({
      requestId,
      rows: [row('history', 'github.com/'), row('typed-search', 'git')],
      inline: 'github.com/',
    })
    const input = {
      value: 'git',
      selectionStart: 1,
      selectionEnd: 1,
      setSelectionRange: vi.fn(),
    }
    const asInput = input as unknown as HTMLInputElement
    requestSuggestions(1, 'git', true, asInput)
    pending.get(lastRequestId())?.(completion(lastRequestId()))
    await settle()
    // The user moved the caret left meanwhile: no completion, the typed row is selected.
    expect(useSuggestionView.getState().view).toMatchObject({ inline: null, selected: 1 })

    input.selectionStart = 3
    input.selectionEnd = 3
    requestSuggestions(1, 'git', true, asInput)
    pending.get(lastRequestId())?.(completion(lastRequestId()))
    await settle()
    expect(useSuggestionView.getState().view).toMatchObject({ inline: 'github.com/', selected: 0 })
  })

  it('asks nothing for blank or overlong text', () => {
    requestSuggestions(1, '   ', false, null)
    requestSuggestions(1, 'x'.repeat(1025), false, null)
    expect(fakeBridge.suggestions.query).not.toHaveBeenCalled()
  })
})
