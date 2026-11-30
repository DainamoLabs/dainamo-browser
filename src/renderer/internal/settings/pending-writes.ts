/** One write of one key, from `createPendingWrites().start()`. */
export interface PendingWrite {
  /** Sends the write once every earlier write of the same key has been answered. */
  send<T>(request: () => Promise<T>): Promise<T>
  /** The write was answered (or refused); it no longer overrides snapshots unless newer. */
  finish(): void
}

/**
 * Optimistic writes of a settings object, per key: writes of a key are sent one after the
 * other, and until the newest one is answered `apply()` lays its value over any snapshot,
 * so an older answer or event arriving late cannot show an older value.
 */
export function createPendingWrites<S extends object>() {
  const newest = new Map<keyof S, { readonly id: number; readonly value: unknown }>()
  const queues = new Map<keyof S, Promise<unknown>>()
  let nextId = 0

  return {
    start<K extends keyof S>(key: K, value: S[K]): PendingWrite {
      const id = ++nextId
      newest.set(key, { id, value })
      return {
        send<T>(request: () => Promise<T>): Promise<T> {
          const previous = queues.get(key) ?? Promise.resolve()
          // An earlier write's failure is its caller's to handle; this one still goes out.
          const run = previous.then(request, request)
          const settled = run.then(
            () => undefined,
            () => undefined,
          )
          queues.set(key, settled)
          void settled.then(() => {
            if (queues.get(key) === settled) queues.delete(key)
          })
          return run
        },
        finish() {
          if (newest.get(key)?.id === id) newest.delete(key)
        },
      }
    },

    /** `snapshot` with the value of each key's newest unanswered write. */
    apply(snapshot: S): S {
      if (newest.size === 0) return snapshot
      const next: Record<keyof S, unknown> = { ...snapshot }
      for (const [key, { value }] of newest) next[key] = value
      return next as S
    },
  }
}
