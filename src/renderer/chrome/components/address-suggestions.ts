import { flushSync } from 'react-dom'
import type { TabId } from '@shared/ipc/contract'
import { MAX_SUGGESTION_QUERY_LENGTH } from '@shared/suggestions/match'
import { createRequestSequence } from '@shared/suggestions/request-sequence'
import { bridge } from '../bridge'
import { setAddressDraft } from '../state/address-drafts'
import {
  afterTyping,
  fillFor,
  isDropdownOpen,
  setSuggestionView,
  useSuggestionView,
  viewFromResult,
  type SuggestionView,
} from '../state/suggestions'

/*
 * The address bar's side of suggestions (docs/architecture.md, "Address-bar suggestions"):
 * asking main as the user types, applying answers (only the latest), inline completion and
 * the dropdown overlay. AddressBar.tsx calls these from its input's events.
 */

/** Answers for older text are dropped: only the latest request's answer is applied. */
const sequence = createRequestSequence()

function report(action: string) {
  return (error: unknown) => {
    console.error(`[suggestions] ${action} failed`, error)
  }
}

/** Shows `text` in the bar for `tabId`, with `selection` selected (an inline completion). */
export function showText(
  tabId: TabId,
  text: string,
  selection: readonly [number, number] | null,
  input: HTMLInputElement | null,
): void {
  flushSync(() => {
    setAddressDraft(tabId, { text, error: null })
  })
  if (selection !== null && input !== null && input.value === text) {
    input.setSelectionRange(selection[0], selection[1])
  }
}

/**
 * Asks main for suggestions for `typed` (what the user typed in tab `tabId`'s bar). The
 * answer is applied only if no newer request was made since and the view was not closed.
 */
export function requestSuggestions(
  tabId: TabId,
  typed: string,
  allowInline: boolean,
  input: HTMLInputElement | null,
): void {
  if (typed.trim() === '' || typed.length > MAX_SUGGESTION_QUERY_LENGTH) {
    closeSuggestions()
    return
  }
  const requestId = sequence.next()
  bridge.suggestions.query(requestId, tabId, typed, allowInline).then((result) => {
    // The stale-answer guard: text typed since (or Esc, a highlighted row) supersedes it.
    if (!sequence.isLatest(result.requestId)) return
    // Completing inline needs the caret where it was: the user may have moved it meanwhile.
    const view = viewFromResult(result, tabId, typed, allowInline && caretUnmoved(typed, input))
    setSuggestionView(view)
    const { text, selection } = fillFor(view, view.selected)
    if (view.inline !== null || text !== input?.value) showText(tabId, text, selection, input)
  }, report('query'))
}

/**
 * Whether the caret is still after what was typed, with only a carried completion (if any)
 * selected after it.
 */
function caretUnmoved(typed: string, input: HTMLInputElement | null): boolean {
  if (input === null) return true
  return input.selectionStart === typed.length && input.selectionEnd === input.value.length
}

/** The user typed: keep the rows until the answer arrives; maybe keep the completion. */
export function typedAhead(tabId: TabId, typed: string, carried: string | null): void {
  const { view } = useSuggestionView.getState()
  if (view?.tabId === tabId) setSuggestionView(afterTyping(view, typed, carried))
}

/** Highlights another row (keyboard): no pending answer may replace what the user picked. */
export function highlight(next: SuggestionView, input: HTMLInputElement | null): void {
  sequence.invalidate()
  setSuggestionView(next)
  const { text, selection } = fillFor(next, next.selected)
  showText(next.tabId, text, selection, input)
}

/**
 * Closes the dropdown and drops pending answers. With `revert`, the bar goes back to what
 * the user typed (an inline completion or a highlighted row's text is removed).
 */
export function closeSuggestions(revert = false, input: HTMLInputElement | null = null): void {
  sequence.invalidate()
  const { view } = useSuggestionView.getState()
  if (view === null) return
  setSuggestionView(null)
  if (revert && input?.value !== view.typed) showText(view.tabId, view.typed, null, input)
}

/** Shows (or moves) the overlay for the current view under `anchor`, or hides it. */
export function syncOverlay(
  view: SuggestionView | null,
  show: boolean,
  anchor: HTMLElement | null,
) {
  if (!show || view === null || !isDropdownOpen(view) || anchor === null) {
    bridge.suggestions.hideOverlay().catch(report('hide'))
    return
  }
  const rect = anchor.getBoundingClientRect()
  const clamp = (value: number) => Math.min(10_000, Math.max(0, Math.round(value)))
  bridge.suggestions
    .showOverlay(view.requestId, view.selected, {
      x: clamp(rect.left),
      y: clamp(rect.top),
      width: clamp(rect.width),
      height: clamp(rect.height),
    })
    .catch(report('show'))
}
