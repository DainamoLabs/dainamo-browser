/**
 * The parts of an Electron `InputEvent` (the `input-event` event) this reads. Keyboard
 * events carry `key` and `isComposing` at run time (Electron 45, observed), although the
 * typings only declare `type` and `modifiers`.
 */
export interface TypingInput {
  readonly type: string
  readonly key?: unknown
  readonly isComposing?: unknown
  readonly modifiers?: readonly string[]
}

/** Keys that edit text without producing a character. */
const EDITING_KEYS: ReadonlySet<string> = new Set(['Backspace', 'Delete'])
/** A key that types one character (one code point). */
const SINGLE_CHARACTER = /^.$/su

/**
 * Whether an input event sent to a page is the user entering text (D-066): a character
 * (`char`, or a key press whose key is one character), Backspace or Delete, IME
 * composition, or a Cmd/Ctrl shortcut, which covers paste and cut. Conservative: a space
 * that scrolls or another shortcut the page receives counts too. Mouse-only form changes
 * (a checkbox, a select) do not: the unsaved-input check finds those (D-082).
 */
export function isTyping(input: TypingInput): boolean {
  if (input.type === 'char') return true
  if (input.type !== 'keyDown' && input.type !== 'rawKeyDown') return false
  const modifiers = input.modifiers ?? []
  if (modifiers.includes('meta') || modifiers.includes('control')) return true
  if (input.isComposing === true) return true
  const { key } = input
  return typeof key === 'string' && (SINGLE_CHARACTER.test(key) || EDITING_KEYS.has(key))
}
