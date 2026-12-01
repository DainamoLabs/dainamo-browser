import { describe, expect, it } from 'vitest'
import { testLogger } from '../storage/testing'
import type { CommandId } from './bindings'
import {
  createCommandRegistry,
  DUPLICATE_WINDOW_MS,
  type CommandContext,
  type CommandHandlers,
} from './command-registry'

function setup() {
  let clock = 1_000
  const calls: [CommandId, CommandContext][] = []
  const handlers = new Proxy({} as CommandHandlers, {
    get: (_target, id: string) => (context: CommandContext) => {
      if (id === 'stop') throw new Error('boom')
      calls.push([id as CommandId, context])
    },
  })
  const log = testLogger()
  const registry = createCommandRegistry({
    platform: 'darwin',
    handlers,
    log,
    now: () => clock,
  })
  return {
    registry,
    calls,
    log,
    advance: (ms: number) => {
      clock += ms
    },
  }
}

describe('command registry', () => {
  it('runs a command in the window it came from', () => {
    const { registry, calls } = setup()
    expect(registry.run('new-tab', { windowId: 3 }, 'keyboard')).toBe(true)
    expect(registry.run('show-settings', { windowId: undefined }, 'menu')).toBe(true)
    expect(calls).toEqual([
      ['new-tab', { windowId: 3 }],
      ['show-settings', { windowId: undefined }],
    ])
  })

  it('runs a key press once when the menu accelerator also fires', () => {
    const { registry, calls, advance } = setup()
    registry.run('new-tab', { windowId: 1 }, 'keyboard')
    advance(5)
    expect(registry.run('new-tab', { windowId: 1 }, 'menu-accelerator')).toBe(false)
    expect(calls).toHaveLength(1)
    // A later accelerator is a new key press, and clicks are never suppressed.
    advance(DUPLICATE_WINDOW_MS)
    expect(registry.run('new-tab', { windowId: 1 }, 'menu-accelerator')).toBe(true)
    registry.run('close-tab', { windowId: 1 }, 'keyboard')
    expect(registry.run('close-tab', { windowId: 1 }, 'menu')).toBe(true)
    // Another command's accelerator is not a duplicate.
    registry.run('reload', { windowId: 1 }, 'keyboard')
    expect(registry.run('back', { windowId: 1 }, 'menu-accelerator')).toBe(true)
    expect(calls.map(([id]) => id)).toEqual([
      'new-tab',
      'new-tab',
      'close-tab',
      'close-tab',
      'reload',
      'back',
    ])
  })

  it('logs a failing command instead of throwing', () => {
    const { registry, log } = setup()
    expect(() => registry.run('stop', { windowId: 1 }, 'keyboard')).not.toThrow()
    expect(log.error).toHaveBeenCalledWith(
      'command failed',
      expect.objectContaining({ id: 'stop' }),
    )
  })

  it('knows every command', () => {
    const { registry } = setup()
    expect(registry.definition('toggle-ai-sidebar').label).toBe('Toggle AI Sidebar')
    expect(() => registry.definition('nope' as CommandId)).toThrow()
  })
})
