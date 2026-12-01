/*
 * Inline autocomplete rules for the address bar (docs/architecture.md, "Address-bar
 * suggestions"). The browser UI applies a completion only while the user types forward at
 * the end of the text; main decides what the completion is.
 */

/** The facts about an `input` event that decide whether it may be completed inline. */
export interface InputChange {
  /** `InputEvent.inputType` ('insertText', 'deleteContentBackward', …). */
  readonly inputType: string
  /** An IME composition is in progress. */
  readonly isComposing: boolean
  readonly selectionStart: number | null
  readonly selectionEnd: number | null
  readonly valueLength: number
}

/**
 * Whether the text may be completed inline after this change: a typed character (not a
 * paste, drop, deletion or IME composition), with the caret at the end of the text.
 */
export function mayInlineComplete(change: InputChange): boolean {
  if (change.isComposing || change.inputType !== 'insertText') return false
  return change.selectionStart === change.valueLength && change.selectionEnd === change.valueLength
}

/**
 * A completion that still applies after the user typed more: they typed the next characters
 * of the completed text, so it is kept (with the rest still selected) until main answers.
 */
export function carriedCompletion(typed: string, previous: string | null): string | null {
  if (previous === null || typed === '' || previous.length <= typed.length) return null
  return previous.toLowerCase().startsWith(typed.toLowerCase())
    ? typed + previous.slice(typed.length)
    : null
}

/** A completion from main, if it extends exactly the text that is typed now. */
export function applicableCompletion(typed: string, completion: string | null): string | null {
  if (completion === null || completion.length <= typed.length) return null
  return completion.startsWith(typed) ? completion : null
}
