import type { ChatDelta } from '@shared/ipc/contract'

/** How often a window gets streamed text at most (D-116). */
export const DELTA_INTERVAL_MS = 50

export interface DeltaCoalescer {
  push(delta: ChatDelta): void
  /** Sends what is pending now. */
  flush(): void
  /** Drops what is pending (a snapshot that includes it is about to be sent). */
  discard(): void
  dispose(): void
}

/**
 * Throttles one window's `chat:delta` events (D-116): the first delta goes out at once, then
 * at most one event per `intervalMs`, carrying everything that arrived in between. A provider
 * streaming thousands of tiny deltas a second costs the browser UI twenty events a second.
 * Deltas are contiguous (`offset` + length = the next offset); a gap, another message or
 * another conversation sends what is pending first.
 */
export function createDeltaCoalescer(
  emit: (delta: ChatDelta) => void,
  intervalMs = DELTA_INTERVAL_MS,
): DeltaCoalescer {
  let pending: ChatDelta | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const send = () => {
    if (pending === null) return
    const delta = pending
    pending = null
    emit(delta)
  }

  const tick = () => {
    if (pending === null) {
      timer = null
      return
    }
    send()
    timer = setTimeout(tick, intervalMs)
  }

  return {
    push(delta) {
      if (
        pending !== null &&
        pending.conversationId === delta.conversationId &&
        pending.messageId === delta.messageId &&
        pending.offset + pending.text.length === delta.offset
      ) {
        pending = { ...pending, text: pending.text + delta.text }
      } else {
        send()
        pending = delta
      }
      if (timer === null) {
        send()
        timer = setTimeout(tick, intervalMs)
      }
    },
    flush: send,
    discard() {
      pending = null
    },
    dispose() {
      pending = null
      if (timer !== null) clearTimeout(timer)
      timer = null
    },
  }
}
