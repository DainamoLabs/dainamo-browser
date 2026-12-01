import { create } from 'zustand'
import type { SuggestionRowState, SuggestionsResult, TabId } from '@shared/ipc/contract'
import { applicableCompletion } from '@shared/suggestions/inline'
import { hasPageSuggestions } from '@shared/suggestions/rank'

/*
 * The address bar's dropdown state (docs/architecture.md, "Address-bar suggestions"). Pure
 * functions, so the keyboard rules are unit tested; AddressBar.tsx wires them to the input.
 */

/** The rows the address bar shows for one answer of main's. */
export interface SuggestionView {
  readonly requestId: number
  readonly tabId: TabId
  /** The text the user typed (without an inline completion or a highlighted row's text). */
  readonly typed: string
  readonly rows: readonly SuggestionRowState[]
  /** The completed text shown in the bar (row 0 opens it), or null. */
  readonly inline: string | null
  readonly selected: number
  /** The rows answer the text in the bar now (false while a newer answer is pending). */
  readonly current: boolean
  /** The user picked the highlighted row with the arrow keys. */
  readonly explicit: boolean
}

function isTypedRow(row: SuggestionRowState): boolean {
  return row.kind === 'typed-url' || row.kind === 'typed-search'
}

/** The "what you typed" row (Enter's default when nothing is completed). */
export function typedRowIndex(rows: readonly SuggestionRowState[]): number {
  return Math.max(0, rows.findIndex(isTypedRow))
}

/**
 * The view for main's answer to `typed`. The completion is used only if inline completion
 * was allowed and it extends exactly what is typed; otherwise the typed row is the default.
 */
export function viewFromResult(
  result: SuggestionsResult,
  tabId: TabId,
  typed: string,
  allowInline: boolean,
): SuggestionView {
  const inline = allowInline ? applicableCompletion(typed, result.inline) : null
  return {
    requestId: result.requestId,
    tabId,
    typed,
    rows: result.rows,
    inline,
    selected: inline !== null ? 0 : typedRowIndex(result.rows),
    current: true,
    explicit: false,
  }
}

/** The user typed more: the rows stay until the next answer, but no longer answer the text. */
export function afterTyping(
  view: SuggestionView,
  typed: string,
  carried: string | null,
): SuggestionView {
  return {
    ...view,
    typed,
    inline: carried,
    selected: carried !== null ? 0 : typedRowIndex(view.rows),
    current: false,
    explicit: false,
  }
}

/**
 * What the bar shows while row `index` is highlighted, and the span to select: a completed
 * row selects the completion, the typed row shows what was typed, others their URL.
 */
export function fillFor(
  view: SuggestionView,
  index: number,
): { readonly text: string; readonly selection: readonly [number, number] | null } {
  const row = view.rows[index]
  if (row === undefined || isTypedRow(row)) return { text: view.typed, selection: null }
  if (index === 0 && view.inline !== null) {
    return { text: view.inline, selection: [view.typed.length, view.inline.length] }
  }
  return { text: row.fill, selection: null }
}

/** Up (-1) or Down (+1) through the rows, stopping at the ends. */
export function moveSelection(view: SuggestionView, delta: number): SuggestionView {
  const selected = Math.min(Math.max(view.selected + delta, 0), view.rows.length - 1)
  return { ...view, selected, explicit: true }
}

export type EnterAction =
  /** Today's Enter: navigate to the bar's text, classified by main. */
  { readonly kind: 'submit' } | { readonly kind: 'open'; readonly index: number }

/**
 * What Enter does. A row other than "what you typed" is opened only if it answers the text
 * in the bar or the user highlighted it; otherwise Enter is exactly what it was without
 * suggestions.
 */
export function enterAction(view: SuggestionView | null): EnterAction {
  if (view === null) return { kind: 'submit' }
  const row = view.rows[view.selected]
  if (row === undefined || isTypedRow(row)) return { kind: 'submit' }
  if (!view.current && !view.explicit) return { kind: 'submit' }
  return { kind: 'open', index: view.selected }
}

/** Whether the dropdown is shown: it has pages, not only what the hint already says. */
export function isDropdownOpen(view: SuggestionView | null): boolean {
  return view !== null && hasPageSuggestions(view.rows)
}

/** The hint for a highlighted row that is not navigated to like typed text. */
export function rowHint(view: SuggestionView | null): string | null {
  if (view === null) return null
  return view.rows[view.selected]?.kind === 'tab' ? 'Switch to tab' : null
}

interface SuggestionViewStore {
  readonly view: SuggestionView | null
}

/** The window's dropdown (one address bar per window). */
export const useSuggestionView = create<SuggestionViewStore>(() => ({ view: null }))

export function setSuggestionView(view: SuggestionView | null): void {
  useSuggestionView.setState({ view })
}
