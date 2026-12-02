import type { Input, WebContents } from 'electron'
import { matchCommand, type KeyInput } from './bindings'
import type { CommandRegistry } from './command-registry'

/** Which of the app's webContents a key press came from. */
export type ShortcutTarget = 'browser-ui' | 'tab'

export interface KeyPress extends KeyInput {
  readonly isAutoRepeat: boolean
  /** An input method (IME) composition is in progress: the key belongs to it. */
  readonly isComposing: boolean
}

export interface DispatchOptions {
  readonly registry: Pick<CommandRegistry, 'platform' | 'definitions' | 'run'>
  readonly target: ShortcutTarget
  /** The window holding the webContents (looked up per key press). */
  readonly windowId: () => number | undefined
}

/**
 * Handles one key press before the page sees it (D-030). A browser shortcut is consumed
 * (`preventDefault`, so the page never receives it and the menu does not also run it) and
 * runs its command once, unless it is a held key's repeat for a command that does not
 * repeat. Pass-through commands (Esc → stop) run only from tab content and leave the key to
 * the page. Keys pressed while an IME composition is active go to the input method (Esc
 * there cancels the composition, not the page load). Page-first commands (find, D-037) are
 * left to the page and the menu. Returns whether the key was consumed.
 */
export function dispatchKeyPress(
  event: { preventDefault(): void },
  input: KeyPress,
  { registry, target, windowId }: DispatchOptions,
): boolean {
  if (input.isComposing) return false
  const command = matchCommand(registry.definitions, input, registry.platform)
  // Page-first commands (find) run from their menu accelerator once the page declined the key.
  if (command === undefined || command.pageFirst) return false
  if (command.passThrough) {
    if (target === 'tab' && !input.isAutoRepeat) {
      registry.run(command.id, { windowId: windowId(), from: target }, 'keyboard')
    }
    return false
  }
  event.preventDefault()
  if (input.isAutoRepeat && !command.repeats) return true
  registry.run(command.id, { windowId: windowId(), from: target }, 'keyboard')
  return true
}

/**
 * Attaches the dispatcher to one of the app's webContents (the browser UI, every tab,
 * adopted popups included), so shortcuts work whichever has focus. Returns the detach
 * function; the listener also goes away with the webContents.
 */
export function attachKeyboardShortcuts(
  contents: WebContents,
  options: DispatchOptions,
): () => void {
  const listener = (event: Electron.Event, input: Input) => {
    dispatchKeyPress(event, input, options)
  }
  contents.on('before-input-event', listener)
  return () => {
    if (!contents.isDestroyed()) contents.off('before-input-event', listener)
  }
}
