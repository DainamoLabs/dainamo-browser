import { describe, expect, it } from 'vitest'
import { CANCELLED_MESSAGE, ModelProviderError, orderedChatEvents } from './chat-stream'
import type { ChatEvent } from './types'

async function collect(events: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const all: ChatEvent[] = []
  for await (const event of events) all.push(event)
  return all
}

async function* from(events: ChatEvent[], error?: Error): AsyncGenerator<ChatEvent> {
  for (const event of events) {
    await Promise.resolve()
    yield event
  }
  if (error !== undefined) throw error
}

const signal = () => new AbortController().signal

describe('orderedChatEvents', () => {
  it('drops empty deltas, keeps one usage and stops at the first terminal event', async () => {
    const events = await collect(
      orderedChatEvents(
        from([
          { kind: 'text-delta', text: '' },
          { kind: 'text-delta', text: 'Hi' },
          { kind: 'usage', usage: { inputTokens: 1, outputTokens: 2 } },
          { kind: 'usage', usage: { inputTokens: 9, outputTokens: 9 } },
          { kind: 'done', reason: 'stop' },
          { kind: 'text-delta', text: 'after' },
        ]),
        signal(),
        'fallback',
      ),
    )
    expect(events).toEqual([
      { kind: 'text-delta', text: 'Hi' },
      { kind: 'usage', usage: { inputTokens: 1, outputTokens: 2 } },
      { kind: 'done', reason: 'stop' },
    ])
  })

  it('ends a stream that stops early with an error', async () => {
    const events = await collect(
      orderedChatEvents(from([{ kind: 'text-delta', text: 'a' }]), signal(), 'Cut off.'),
    )
    expect(events.at(-1)).toEqual({ kind: 'error', code: 'unknown', message: 'Cut off.' })
  })

  it('maps a thrown provider error to its code, anything else to the fallback', async () => {
    const provider = await collect(
      orderedChatEvents(
        from([], new ModelProviderError('unauthorized', 'Key refused.')),
        signal(),
        'x',
      ),
    )
    expect(provider).toEqual([{ kind: 'error', code: 'unauthorized', message: 'Key refused.' }])
    const other = await collect(
      orderedChatEvents(from([], new Error('secret sk-123 body')), signal(), 'Failed.'),
    )
    expect(other).toEqual([{ kind: 'error', code: 'unknown', message: 'Failed.' }])
  })

  it('ends with cancelled once the signal is aborted, closing the source', async () => {
    const controller = new AbortController()
    let closed = false
    async function* source(): AsyncGenerator<ChatEvent> {
      try {
        for (;;) {
          await Promise.resolve()
          yield { kind: 'text-delta', text: 'x' }
        }
      } finally {
        closed = true
      }
    }
    const events: ChatEvent[] = []
    for await (const event of orderedChatEvents(source(), controller.signal, 'f')) {
      events.push(event)
      if (events.length === 2) controller.abort()
    }
    expect(events.at(-1)).toEqual({ kind: 'error', code: 'cancelled', message: CANCELLED_MESSAGE })
    expect(events.filter((event) => event.kind === 'error')).toHaveLength(1)
    expect(closed).toBe(true)
  })

  it('emits only cancelled for an already aborted signal', async () => {
    const controller = new AbortController()
    controller.abort()
    const events = await collect(
      orderedChatEvents(from([{ kind: 'done', reason: 'stop' }]), controller.signal, 'f'),
    )
    expect(events).toEqual([{ kind: 'error', code: 'cancelled', message: CANCELLED_MESSAGE }])
  })
})
