import type { ChatErrorCode, ChatEvent } from './types'

/**
 * A provider failure with a code and a message that is safe to show the user: it never holds
 * a credential or a raw response body (D-111). `listModels` rejects with it; `chat` ends with
 * an `error` event made from it.
 */
export class ModelProviderError extends Error {
  constructor(
    readonly code: ChatErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'ModelProviderError'
  }
}

export const CANCELLED_MESSAGE = 'Stopped.'

/** Read through a call, so TypeScript does not narrow it across awaits. */
const isAborted = (signal: AbortSignal): boolean => signal.aborted

const cancelled = (): ChatEvent => ({
  kind: 'error',
  code: 'cancelled',
  message: CANCELLED_MESSAGE,
})

/**
 * Enforces `ChatEvent`'s order contract on an adapter's raw events: empty text deltas
 * dropped, at most one `usage`, then exactly one `done` or `error` as the last event. A
 * source that throws ends with an `error` (a `ModelProviderError`'s own code and message,
 * else `unknown` with `fallbackMessage`); one that stops without a terminal event ends with
 * an `error` too. Once `signal` is aborted the stream ends with `cancelled`. Leaving the
 * loop early closes the source (its `finally` blocks run, so its request is cancelled).
 */
export async function* orderedChatEvents(
  source: AsyncIterable<ChatEvent>,
  signal: AbortSignal,
  fallbackMessage: string,
): AsyncGenerator<ChatEvent, void, undefined> {
  if (signal.aborted) {
    yield cancelled()
    return
  }
  let usageSent = false
  try {
    for await (const event of source) {
      if (isAborted(signal)) {
        yield cancelled()
        return
      }
      switch (event.kind) {
        case 'text-delta':
          if (event.text !== '') yield event
          break
        case 'tool-call':
          yield event
          break
        case 'usage':
          if (!usageSent) {
            usageSent = true
            yield event
          }
          break
        case 'done':
        case 'error':
          yield event
          return
      }
    }
  } catch (error) {
    if (isAborted(signal)) yield cancelled()
    else if (error instanceof ModelProviderError) {
      yield { kind: 'error', code: error.code, message: error.message }
    } else yield { kind: 'error', code: 'unknown', message: fallbackMessage }
    return
  }
  yield isAborted(signal)
    ? cancelled()
    : { kind: 'error', code: 'unknown', message: fallbackMessage }
}
