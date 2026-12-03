import { describe, expect, it } from 'vitest'
import type { ChatSnapshot } from '@shared/ipc/contract'
import { applyDelta } from './chat-deltas'

const ID = '00000000-0000-4000-8000-000000000001'
const snapshot = (text: string): ChatSnapshot => ({
  conversationId: ID,
  isPrivate: false,
  saved: false,
  title: null,
  messages: [
    {
      id: 1,
      role: 'user',
      text: 'q',
      status: 'complete',
      model: null,
      truncated: false,
      error: null,
      attachments: [],
      research: null,
    },
    {
      id: 2,
      role: 'assistant',
      text,
      status: 'streaming',
      model: null,
      truncated: false,
      error: null,
      attachments: [],
      research: null,
    },
  ],
  streaming: true,
  model: null,
  hasProviders: true,
  canRegenerate: false,
  full: false,
  attachments: [],
  confirmation: null,
  research: null,
})

describe('applyDelta', () => {
  it('appends a delta that starts where the answer ends', () => {
    expect(
      applyDelta(snapshot('Hel'), { conversationId: ID, messageId: 2, offset: 3, text: 'lo' })
        ?.messages[1]?.text,
    ).toBe('Hello')
  })

  it('ignores a delta a snapshot already included', () => {
    const current = snapshot('Hello')
    expect(applyDelta(current, { conversationId: ID, messageId: 2, offset: 3, text: 'lo' })).toBe(
      current,
    )
  })

  it('asks for a fresh snapshot on a gap, another message or conversation, or none yet', () => {
    const current = snapshot('Hel')
    expect(applyDelta(current, { conversationId: ID, messageId: 2, offset: 5, text: 'x' })).toBe(
      null,
    )
    expect(applyDelta(current, { conversationId: ID, messageId: 3, offset: 0, text: 'x' })).toBe(
      null,
    )
    expect(
      applyDelta(current, {
        conversationId: '00000000-0000-4000-8000-000000000002',
        messageId: 2,
        offset: 3,
        text: 'x',
      }),
    ).toBe(null)
    expect(applyDelta(null, { conversationId: ID, messageId: 2, offset: 0, text: 'x' })).toBe(null)
  })
})
