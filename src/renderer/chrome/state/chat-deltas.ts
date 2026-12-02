import type { ChatDelta, ChatSnapshot } from '@shared/ipc/contract'

/**
 * Appends streamed text to its answer. A delta must start where the answer's text ends; one
 * already included (a snapshot overtook it) is ignored, and any other gap re-reads main's
 * snapshot rather than showing a garbled answer.
 */
export function applyDelta(snapshot: ChatSnapshot | null, delta: ChatDelta): ChatSnapshot | null {
  if (snapshot?.conversationId !== delta.conversationId) return null
  const index = snapshot.messages.findLastIndex((message) => message.id === delta.messageId)
  const message = snapshot.messages[index]
  if (message === undefined) return null
  if (delta.offset + delta.text.length <= message.text.length) return snapshot
  if (delta.offset !== message.text.length) return null
  const messages = snapshot.messages.slice()
  messages[index] = { ...message, text: message.text + delta.text }
  return { ...snapshot, messages }
}
