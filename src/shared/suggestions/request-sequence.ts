/**
 * Numbers requests so only the answer to the latest one is used: suggestions arrive
 * asynchronously, and an answer for older text must never replace a newer one.
 */
export interface RequestSequence {
  /** Starts a request and returns its id (1, 2, …). */
  next(): number
  /** Whether `id` is the latest request and was not invalidated since. */
  isLatest(id: number): boolean
  /** Drops every pending request (e.g. the dropdown closed or a row was highlighted). */
  invalidate(): void
}

export function createRequestSequence(): RequestSequence {
  let latest = 0
  let valid = false
  return {
    next() {
      latest += 1
      valid = true
      return latest
    },
    isLatest: (id) => valid && id === latest,
    invalidate() {
      valid = false
    },
  }
}
