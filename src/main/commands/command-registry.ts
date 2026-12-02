import type { Platform } from '@shared/platform'
import type { Logger } from '../logging'
import { commandDefinitions, type CommandDefinition, type CommandId } from './bindings'
import type { ShortcutTarget } from './keyboard-dispatcher'

/** Where a command applies: the window (by id) it was used from, if any. */
export interface CommandContext {
  readonly windowId: number | undefined
  /** For a key press: whether it came from the browser UI or a tab; unknown for the menu. */
  readonly from?: ShortcutTarget
}

/**
 * How a command was invoked: a key press seen by the `before-input-event` dispatcher, a menu
 * click, or a menu accelerator (the menu's own key handling).
 */
export type CommandSource = 'keyboard' | 'menu' | 'menu-accelerator'

export type CommandHandlers = Readonly<Record<CommandId, (context: CommandContext) => void>>

export interface CommandRegistry {
  readonly platform: Platform
  readonly definitions: readonly CommandDefinition[]
  definition(id: CommandId): CommandDefinition
  /** Runs a command; false if it was skipped as a duplicate of the same key press. */
  run(id: CommandId, context: CommandContext, source: CommandSource): boolean
}

/**
 * A menu accelerator arriving this soon after the dispatcher ran the same command is the
 * same key press: the dispatcher's preventDefault() normally keeps the menu from seeing it at
 * all (Electron documents this), and this guards against a platform where it does not.
 */
export const DUPLICATE_WINDOW_MS = 300

export interface CommandRegistryOptions {
  readonly platform: Platform
  readonly handlers: CommandHandlers
  readonly log: Logger
  readonly now?: () => number
}

/**
 * The single place browser commands run (D-030), whether from the keyboard or the menu.
 * A failing command is logged and does not break the key handling or the menu.
 */
export function createCommandRegistry({
  platform,
  handlers,
  log,
  now = Date.now,
}: CommandRegistryOptions): CommandRegistry {
  const definitions = commandDefinitions(platform)
  const byId = new Map(definitions.map((definition) => [definition.id, definition]))
  let lastKeyboard: { readonly id: CommandId; readonly at: number } | null = null

  return {
    platform,
    definitions,
    definition(id) {
      const definition = byId.get(id)
      if (definition === undefined) throw new Error(`unknown command ${id}`)
      return definition
    },
    run(id, context, source) {
      const at = now()
      if (
        source === 'menu-accelerator' &&
        lastKeyboard !== null &&
        lastKeyboard.id === id &&
        at - lastKeyboard.at < DUPLICATE_WINDOW_MS
      ) {
        log.debug('ignored a menu accelerator the keyboard dispatcher already handled', { id })
        return false
      }
      if (source === 'keyboard') lastKeyboard = { id, at }
      try {
        handlers[id](context)
      } catch (error) {
        log.error('command failed', { id, source, error })
      }
      return true
    },
  }
}
