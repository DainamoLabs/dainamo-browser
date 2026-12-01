import { describe, expect, expectTypeOf, it } from 'vitest'
import type { ChatEvent, ChatRequest, ModelCapabilities, ModelProvider } from './types'

/** A provider that echoes the last user message: proves the interfaces fit together. */
const echoProvider: ModelProvider = {
  id: 'echo',
  displayName: 'Echo',
  location: 'local',
  listModels: () => Promise.resolve([{ id: 'echo-1', displayName: 'Echo 1', providerId: 'echo' }]),
  capabilities: (): Promise<ModelCapabilities> =>
    Promise.resolve({
      streaming: true,
      tools: false,
      vision: false,
      contextWindow: 1024,
      maxOutputTokens: null,
    }),
  async *chat(request, { signal }): AsyncIterable<ChatEvent> {
    await Promise.resolve()
    if (signal.aborted) {
      yield { kind: 'error', code: 'cancelled', message: 'Cancelled' }
      return
    }
    const last = request.messages.at(-1)
    for (const part of last?.content ?? []) {
      if (part.kind === 'text') yield { kind: 'text-delta', text: part.text }
    }
    yield { kind: 'done', reason: 'stop' }
  },
}

const collect = async (events: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> => {
  const all: ChatEvent[] = []
  for await (const event of events) all.push(event)
  return all
}

const request: ChatRequest = {
  model: 'echo-1',
  messages: [{ role: 'user', content: [{ kind: 'text', text: 'hello' }] }],
}

describe('core/ai types', () => {
  it('describe a provider that streams events and ends with done', async () => {
    const events = await collect(
      echoProvider.chat(request, { signal: new AbortController().signal }),
    )
    expect(events).toEqual([
      { kind: 'text-delta', text: 'hello' },
      { kind: 'done', reason: 'stop' },
    ])
  })

  it('cancel through an AbortSignal', async () => {
    const abort = new AbortController()
    abort.abort()
    const events = await collect(echoProvider.chat(request, { signal: abort.signal }))
    expect(events).toEqual([{ kind: 'error', code: 'cancelled', message: 'Cancelled' }])
  })

  it('keep untrusted text distinct from instructions', () => {
    type Part = ChatRequest['messages'][number]['content'][number]
    expectTypeOf<Extract<Part, { kind: 'untrusted-text' }>>().toHaveProperty('source')
    expectTypeOf<ModelProvider['chat']>().returns.toEqualTypeOf<AsyncIterable<ChatEvent>>()
  })
})
